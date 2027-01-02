import { createUiIcon, renderConvergenceSvg, mountTurgaliumHeroSvg, renderTurgaliumUiIcon } from './turgalium-svg.js?v=14';
import {
  claimCctpOnSolana,
  connectCoinbaseSmartWallet,
  connectDualVmWallet,
  connectEvmWallet,
  connectFamilyWallet,
  connectSolanaWallet,
  connectWalletConnect,
  createChainBatchPrequoter,
  disconnectEvmWallet,
  disconnectFamilyWallet,
  disconnectSolanaWallet,
  executeNonEvmDirectBatch,
  findMatchingSolanaWalletForEvm,
  getActiveAutoSignSession,
  getConnectedEvmAddress,
  getConnectedFamilyWallet,
  getConnectedSolanaAddress,
  getConnectedSolanaWalletName,
  getConnectedWalletName,
  getEffectiveWalletConnectProjectId,
  getMobileEvmDeepLinks,
  getMobileSolanaDeepLinks,
  getWalletBatchCapabilities,
  getWalletConnectorConfig,
  isChainBatchSupported,
  isMobileBrowser,
  isSolanaSignAllSupported,
  isUserRejectedError,
  isValidSolanaBase58,
  listAvailableEvmWallets,
  listAvailableFamilyWallets,
  listAvailableSolanaWallets,
  loadWalletConnectorConfig,
  preloadWalletSdks,
  refreshInstalledWallets,
  requestErc7715SessionGrant,
  restoreRememberedWalletSession,
  revokeAutoSignSession,
  sendEip5792Batch,
  sendRealEvmTransaction,
  setSavedWalletConnectProjectId,
  signAndSendSolanaVersionedTx,
  signFamilyGaslessIntent,
  signGaslessTypedData,
  subscribeWalletDiscovery,
  waitForEip5792Batch,
} from './wallets.js?v=17';
import {
  clearClientHydrateSnapshots,
  createSpeculativePrewarmer,
  getAdaptivePollScheduleMs,
  readClientHydrateSnapshot,
  writeClientHydrateSnapshot,
} from './step-hooks.js?v=1';

const workspacePrewarmer = createSpeculativePrewarmer();
const emptyTransferRow = document.querySelector('#liveExecLogBody .activity-empty');
let activeStepHookStatus = null; // { activeStep: 'sign' | 'confirm' | null, detail: string }
let prewarmTimer = null;

let currentScan = null;
let currentPlan = null;
let selectedAssetIds = new Set();
let batchRescuedDustIds = new Set();
let lastDustPlan = null;
let activeFamily = 'evm';
let selectedMoveFamily = '';
let familyMetas = {};
let activeFilter = 'all';
let activeChainFilter = 'all';
let activeView = 'scanner';
let viewRevision = 0;
let executionMode = 'direct'; // 'direct' | 'gasless'
let uiMode = 'lite'; // 'lite' | 'pro'
const toolsVisible = { lite: false, pro: false };
let outputAsset = 'USDC';
let heroScene = null;
let contractData = null;
let activeContractId = 'router';
let solanaBalances = null;
let latestPreSignProof = null;
let backgroundJobs = [];
let activeJobId = null;
let bgPollTimer = null;
let unifiedWallets = []; // [{ address, label, family }]
let agentMandates = [];
let agentApprovals = [];
let pluginSetupData = null;
let lastIssuedTokens = { claude_mcp: null, chatgpt_action: null };
let latestIssuedToken = null;
let defiStepperState = null;
let manualDestConfirmedAddress = null;
let isSweepQueueRunning = false;
const executingChains = new Set();
let planSeq = 0;
let solBalSeq = 0;
let adminSessionRequired = false;
let adminSessionLoaded = false;
let adminSessionToken = (() => {
  try {
    return window.sessionStorage?.getItem('turgalium_admin_session') || '';
  } catch {
    return '';
  }
})();

const ADMIN_SESSION_STORAGE_KEY = 'turgalium_admin_session';
const INFLIGHT_BRIDGES_STORAGE_KEY = 'turgalium_inflight_bridges_v1';
const LOCAL_SWEEP_JOBS_STORAGE_KEY = 'turgalium_local_jobs_v1';
const LOCAL_SWEEP_JOBS_MAX_ITEMS = 20;
const INFLIGHT_BRIDGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const INFLIGHT_BRIDGE_MAX_ITEMS = 25;

let inFlightBridges = [];
let inFlightPollTimer = null;
let inFlightPollInProgress = false;
let activeReceiptData = null;
const observedActiveJobIds = new Set();
const shownReceiptJobIds = new Set();

function isAdminLocked() {
  return Boolean(adminSessionRequired && !adminSessionToken);
}

function canAccessAdminRoutes() {
  return adminSessionLoaded && !isAdminLocked();
}

function getAdminHeaders() {
  return adminSessionToken ? { 'X-Turgalium-Admin-Session': adminSessionToken } : {};
}

window.__turgaliumAdminAuth = {
  isAdminLocked,
  canAccessAdmin: canAccessAdminRoutes,
  getHeaders: getAdminHeaders,
};
const UI_MODE_STORAGE_KEY = 'turgalium_ui_mode';
const PRO_ONLY_FILTERS = new Set(['low_efficiency', 'burn', 'skipped']);
const PRO_ONLY_VIEWS = new Set(['agents', 'contract']);
const VALID_VIEWS = new Set(['scanner', 'portfolio', 'sol-yield', 'activity', 'ai', 'agents', 'contract']);
let isOpeningPortfolioStudio = false;
// Neutral all-zero Solana System Program address used strictly for read-only /api/plan previews
// when the user has not yet connected or entered a Solana destination. Never used for execution.
const PREVIEW_SOLANA_PLACEHOLDER = '11111111111111111111111111111111';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const escHtml = escapeHtml;

function safeInt(val) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}

function safeNum(val) {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function safeHttpUrl(url) {
  const raw = String(url || '').trim();
  if (!raw || raw.startsWith('//')) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

function safeTxHash(hash) {
  const s = String(hash || '').trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s;
  if (/^[1-9A-HJ-NP-Za-km-z]{32,128}$/.test(s)) return s;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return s;
  return null;
}

function safeExplorerTxUrl(explorerBase, txHash) {
  const cleanHash = safeTxHash(txHash);
  const base = String(explorerBase || '').trim().replace(/\/+$/, '');
  if (!cleanHash || !/^https:\/\//i.test(base)) return null;
  return `${base}/tx/${encodeURIComponent(cleanHash)}`;
}

function safeWalletIconUrl(iconUrl, fallbackLocal) {
  const raw = String(iconUrl || '').trim();
  if (!raw) return fallbackLocal;
  if (/^\/logos\/[a-z0-9._-]+\.(svg|png|webp)$/i.test(raw)) return raw;
  if (/^data:image\/(png|jpeg|webp|gif|svg\+xml)(;charset=[^;,]+)?(;base64)?,/i.test(raw)) return raw;
  return fallbackLocal;
}

function csvCell(val) {
  const raw = String(val ?? '');
  const hadLeadingTrigger = /^[=+\-@\t\r]/.test(raw);
  // Strip CR/LF and NUL control characters so no cell can break CSV row boundaries
  let cleaned = raw
    .replace(/^[\r\n]+/, '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\u0000/g, '');
  if (hadLeadingTrigger || /^[=+\-@\t\r]/.test(cleaned) || /^\s+[=+\-@]/.test(cleaned)) {
    cleaned = `'${cleaned}`;
  }
  return `"${cleaned.replaceAll('"', '""')}"`;
}

function needsDarkLogoBacking(str) {
  const s = String(str || '').toLowerCase();
  return s.includes('mantle') || s.includes('blast') || s.includes('solflare');
}

function getVerifiedSolanaDestination() {
  const raw = document.getElementById('solanaDestInput')?.value?.trim() || '';
  if (!raw || !isValidSolanaBase58(raw)) return null;
  const connectedSol = getConnectedSolanaAddress();
  if (connectedSol && connectedSol === raw) return raw;
  const chk = document.getElementById('manualDestConfirmChk');
  if (chk?.checked && manualDestConfirmedAddress === raw) return raw;
  return null;
}

function syncDestinationUiState() {
  const input = document.getElementById('solanaDestInput');
  const summaryEl = document.getElementById('destAddrSummary');
  const confirmWrap = document.getElementById('manualDestConfirmWrap');
  const confirmChk = document.getElementById('manualDestConfirmChk');
  const mandateNote = document.getElementById('mandateLockedDestNote');

  const raw = input?.value?.trim() || '';
  const connectedSol = getConnectedSolanaAddress();
  const solWalletName = getConnectedSolanaWalletName();
  const isConnectedMatch = Boolean(connectedSol && connectedSol === raw);
  if (raw && !currentScan) document.getElementById('scanOptionsBtn').setAttribute('aria-expanded', 'true');
  const isValid = Boolean(raw && isValidSolanaBase58(raw));

  if (confirmWrap) {
    const showManualConfirm = Boolean(raw && !isConnectedMatch);
    confirmWrap.classList.toggle('hidden', !showManualConfirm);
    if (!showManualConfirm && confirmChk) {
      confirmChk.checked = false;
      manualDestConfirmedAddress = null;
    }
  }

  if (summaryEl) {
    summaryEl.classList.toggle('mono', Boolean(raw));
    if (!raw) {
      summaryEl.textContent = 'Connect Solana or enter destination';
    } else if (!isValid) {
      summaryEl.textContent = 'Invalid Solana address';
    } else if (isConnectedMatch) {
      summaryEl.textContent = solWalletName
        ? `${solWalletName} · ${shortAddr(raw)}`
        : shortAddr(raw);
    } else if (confirmChk?.checked && manualDestConfirmedAddress === raw) {
      summaryEl.textContent = `Manual (Verified) · ${shortAddr(raw)}`;
    } else {
      summaryEl.textContent = `Unconfirmed · ${shortAddr(raw)}`;
    }
  }

  if (mandateNote) {
    const verified = getVerifiedSolanaDestination();
    mandateNote.textContent = verified
      ? `Locked destination → ${shortAddr(verified)}`
      : 'Connect Solana or confirm a destination address first';
    const destDot = document.getElementById('mandateDestDot');
    destDot?.classList.toggle('is-ready', Boolean(verified));
    const inlineConnectBtn = document.getElementById('mandateConnectSolBtn');
    inlineConnectBtn?.classList.toggle('hidden', Boolean(verified));
  }
}

function requireVerifiedSolanaDestination(actionLabel = 'sweep') {
  const verified = getVerifiedSolanaDestination();
  if (verified) return verified;

  const wrap = document.getElementById('destEditWrap');
  const input = document.getElementById('solanaDestInput');
  const chk = document.getElementById('manualDestConfirmChk');
  wrap?.classList.remove('hidden');
  syncDestinationUiState();

  const raw = input?.value?.trim() || '';
  if (!raw) {
    showToast(`Connect a Solana wallet or enter & confirm a Solana destination before you ${actionLabel}.`);
    input?.focus();
  } else if (!isValidSolanaBase58(raw)) {
    showToast('Enter a valid Solana destination address before proceeding.');
    input?.focus();
  } else {
    showToast('Check "I verified this Solana destination address" (or connect Solana) before proceeding.');
    chk?.focus();
  }
  return null;
}

function clearSolanaDestinationUi() {
  const input = document.getElementById('solanaDestInput');
  const chk = document.getElementById('manualDestConfirmChk');
  const badge = document.getElementById('solanaLiveBalanceBadge');
  if (input) input.value = '';
  if (chk) chk.checked = false;
  manualDestConfirmedAddress = null;
  solanaBalances = null;
  if (badge) badge.textContent = '';
  syncDestinationUiState();
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('turgalium:solana-address-active', { detail: { address: '', refresh: false } })
    );
  }
}

function buildEffectiveScanForPlan() {
  if (!currentScan) return null;
  if (!batchRescuedDustIds.size) return currentScan;
  return {
    ...currentScan,
    assets: currentScan.assets.map((a) => {
      if (
        batchRescuedDustIds.has(a.id) &&
        selectedAssetIds.has(a.id) &&
        (a.action === 'SKIP_GAS_NEGATIVE' || a.action === 'SKIP_NEGATIVE_ROI')
      ) {
        return {
          ...a,
          action: 'SELL_AND_BRIDGE',
          actionReason: 'Batch-rescued dust token promoted into single chain swap & bridge',
        };
      }
      return a;
    }),
  };
}

function shortAddr(addr) {
  if (!addr || addr.length <= 12) return addr || '—';
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

function fmtUsd(val) {
  const n = Number(val || 0);
  if (n >= 10000) return `$${(n / 1000).toFixed(1)}k`;
  if (n >= 1000) return `$${(n / 1000).toFixed(2)}k`;
  return `$${n.toFixed(2)}`;
}

function formatCompactBalance(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e15) {
    return n.toExponential(2).replace('+', '');
  }
  if (abs >= 1e12) return `${(n / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (abs >= 1e5) return `${(n / 1e3).toFixed(1)}K`;
  if (abs < 0.0001) return '<0.0001';
  return n.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

const PRESERVATION_FEE_BRACKETS = [
  { minGrossUsd: 0, maxGrossUsd: 50, feeBps: 500, capUsd: null, tierLabel: 'Micro-Dust (<$50)' },
  { minGrossUsd: 50, maxGrossUsd: 500, feeBps: 100, capUsd: null, tierLabel: 'Small ($50–$500)' },
  { minGrossUsd: 500, maxGrossUsd: 5000, feeBps: 25, capUsd: null, tierLabel: 'Mid ($500–$5k)' },
  { minGrossUsd: 5000, maxGrossUsd: null, feeBps: 10, capUsd: 50, tierLabel: 'Principal ($5k+)' },
];

function computeTieredPreservationFee(grossUsdInput) {
  const raw = Number(grossUsdInput);
  const grossUsd = Number.isFinite(raw) && raw > 0 ? Number(raw.toFixed(2)) : 0;
  const legacy7PctUsd = Number(((grossUsd * 700) / 10_000).toFixed(2));
  return {
    grossUsd,
    feeBps: 0,
    effectiveFeeBps: 0,
    feePercentLabel: '0%',
    feeUsd: 0,
    capUsd: 0,
    capApplied: false,
    legacy7PctUsd,
    savedVs7PctUsd: legacy7PctUsd,
    tierLabel: 'Open Source (0% Fee)',
  };
}

function showToast(msg) {
  const host = document.getElementById('toastRegion');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast-msg';
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 180ms ease';
    setTimeout(() => el.remove(), 200);
  }, 3200);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...getAdminHeaders(),
      ...(opts.headers || {}),
    },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function uiIcon(name, size = 13) {
  if (!name) return '';
  return renderTurgaliumUiIcon(name, size);
}

function detectAddressFamily(raw, preferredFamily = activeFamily) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const first = s.includes(',') ? s.split(',')[0].trim() : s;
  if (/^0x[0-9a-fA-F]{40}$/.test(first) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.eth$/i.test(first)) {
    return 'evm';
  }
  if (/^0x[0-9a-fA-F]{64}$/.test(first)) {
    return preferredFamily === 'aptos' ? 'aptos' : 'sui';
  }
  if ((preferredFamily === 'aptos' || preferredFamily === 'sui') && /^0x[0-9a-fA-F]{1,63}$/.test(first)) {
    return preferredFamily;
  }
  if (/^(cosmos|osmo|celestia|noble|inj|neutron)1[0-9a-z]{20,}$/i.test(first)) {
    return 'cosmos';
  }
  if (/^(EQ|UQ|kQ|0Q)[A-Za-z0-9_-]{46}$/.test(first) || /^-?[0-9]+:[0-9a-fA-F]{64}$/.test(first)) {
    return 'ton';
  }
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(first)) {
    return 'tron';
  }
  if (/^(bc1[0-9a-z]{25,87}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/i.test(first)) {
    return 'btc';
  }
  return null;
}

window.__turgaliumDetectAddressFamily = detectAddressFamily;

function getWalletLogoPath(name, rdns = '') {
  const s = `${name || ''} ${rdns || ''}`.toLowerCase();
  if (s.includes('metamask')) return '/logos/metamask.svg';
  if (s.includes('rabby')) return '/logos/rabby.svg';
  if (s.includes('phantom')) return '/logos/phantom.svg';
  if (s.includes('coinbase')) return '/logos/coinbase.svg';
  if (s.includes('walletconnect')) return '/logos/walletconnect.svg';
  if (s.includes('okx') || s.includes('okex')) return '/logos/okx.svg';
  if (s.includes('backpack')) return '/logos/backpack.svg';
  if (s.includes('solflare')) return '/logos/solflare.svg';
  if (s.includes('trust')) return '/logos/trust.svg';
  if (s.includes('brave')) return '/logos/brave.svg';
  if (s.includes('rainbow')) return '/logos/rainbow.svg';
  if (s.includes('ledger')) return '/logos/ledger.svg';
  if (s.includes('keplr')) return '/logos/keplr.svg';
  if (s.includes('leap')) return '/logos/leap.svg';
  if (s.includes('cosmostation')) return '/logos/cosmostation.svg';
  if (s.includes('slush') || s.includes('sui')) return '/logos/slush.svg';
  if (s.includes('petra')) return '/logos/petra.svg';
  if (s.includes('tonkeeper') || s.includes('openmask')) return '/logos/tonkeeper.svg';
  if (s.includes('tronlink')) return '/logos/tronlink.svg';
  if (s.includes('unisat')) return '/logos/unisat.svg';
  if (s.includes('xverse')) return '/logos/xverse.svg';
  return '/logos/ethereum.svg';
}

function getFamilyLogoPath(family) {
  const f = String(family || 'evm').toLowerCase();
  if (f === 'evm') return '/logos/ethereum.svg';
  if (['cosmos', 'sui', 'aptos', 'ton', 'tron', 'btc'].includes(f)) return `/logos/${f}.svg`;
  return '/logos/ethereum.svg';
}

function getChainLogoPath(chain) {
  const c = String(chain || '').toLowerCase();
  if (c === 'cosmoshub') return '/logos/cosmos.svg';
  if (
    [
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
      'celestia',
      'noble',
      'injective',
      'neutron',
      'osmosis',
      'sui',
      'aptos',
      'ton',
      'tron',
      'btc',
      'solana',
    ].includes(c)
  ) {
    return `/logos/${c}.svg`;
  }
  return '/logos/ethereum.svg';
}

function getProtocolLogoPath(protocol) {
  const p = String(protocol || '').toLowerCase();
  if (!p) return null;
  if (p.includes('aave')) return '/logos/aave.svg';
  if (p.includes('lido')) return '/logos/lido.svg';
  if (p.includes('compound')) return '/logos/compound.svg';
  if (p.includes('morpho')) return '/logos/morpho.svg';
  if (p.includes('uniswap')) return '/logos/uniswap.svg';
  if (p.includes('curve')) return '/logos/curve.svg';
  if (p.includes('spark')) return '/logos/spark.svg';
  if (p.includes('ethena')) return '/logos/ethena.svg';
  if (p.includes('sky') || p.includes('maker')) return '/logos/sky.svg';
  if (p.includes('yearn')) return '/logos/yearn.svg';
  if (p.includes('aerodrome')) return '/logos/aerodrome.svg';
  if (p.includes('velodrome')) return '/logos/vault.svg';
  if (p.includes('hyperlend')) return '/logos/hyperlend.svg';
  if (p.includes('kodiak')) return '/logos/kodiak.svg';
  if (p.includes('bex') || p.includes('balancer')) return '/logos/bex.svg';
  if (p.includes('moonwell')) return '/logos/moonwell.svg';
  if (p.includes('pendle')) return '/logos/vault.svg';
  if (p.includes('jupiter')) return '/logos/jupiter.svg';
  if (p.includes('kamino')) return '/logos/kamino.svg';
  if (p.includes('sanctum')) return '/logos/sanctum.svg';
  if (p.includes('osmosis')) return '/logos/osmosis.svg';
  if (p.includes('cosmos')) return '/logos/cosmos.svg';
  if (p.includes('sui')) return '/logos/sui.svg';
  if (p.includes('vault') || p.includes('4626')) return '/logos/vault.svg';
  return '/logos/vault.svg';
}

function getTokenLogoPath(symbol, chain) {
  const sym = String(symbol || '').trim().toUpperCase();
  const chainLogo = getChainLogoPath(chain);
  if (!sym) return chainLogo;
  if (sym === 'USDC' || sym === 'USDBC' || sym === 'USDC.E' || sym === 'USDCE') return '/logos/usdc.svg';
  if (sym === 'USDT' || sym === 'USDT0' || sym === 'USD₮0') return '/logos/usdt.svg';
  if (sym === 'WBTC' || sym === 'BTCB' || sym === 'CBBTC' || sym === 'BTC') return '/logos/wbtc.svg';
  if (sym === 'DAI' || sym === 'SDAI' || sym === 'USDS' || sym === 'SUSDS') return '/logos/dai.svg';
  if (sym === 'JUPSOL') return '/logos/jupsol.svg';
  if (sym === 'WSTETH' || sym === 'STETH') return '/logos/wsteth.svg';
  if (sym === 'USDE' || sym === 'SUSDE') return '/logos/usde.svg';
  if (sym === 'ETH' || sym === 'WETH') return '/logos/ethereum.svg';
  if (sym === 'SOL' || sym === 'WSOL') return '/logos/solana.svg';
  if (sym === 'ARB') return '/logos/arbitrum.svg';
  if (sym === 'OP') return '/logos/optimism.svg';
  if (sym === 'AAVE') return '/logos/aave.svg';
  if (sym === 'UNI') return '/logos/uniswap.svg';
  if (sym === 'GNO') return '/logos/gnosis.svg';
  if (sym === 'MON' || sym === 'WMON' || sym === 'SMON' || sym === 'SHMON' || sym === 'GMON' || sym === 'HMON') return '/logos/monad.svg';
  if (sym === 'ZK') return '/logos/zksync.svg';
  if (sym === 'BNB' || sym === 'WBNB') return '/logos/bnb.svg';
  if (sym === 'AVAX' || sym === 'WAVAX') return '/logos/avalanche.svg';
  if (sym === 'POL' || sym === 'MATIC' || sym === 'WMATIC') return '/logos/polygon.svg';
  if (sym === 'HYPE' || sym === 'WHYPE') return '/logos/hyperevm.svg';
  if (sym === 'BERA' || sym === 'WBERA') return '/logos/berachain.svg';
  if (sym === 'S' || sym === 'WS') return '/logos/sonic.svg';
  if (sym === 'WLD') return '/logos/worldchain.svg';
  if (sym === 'AERO') return '/logos/aerodrome.svg';
  if (sym === 'TIA') return '/logos/celestia.svg';
  if (sym === 'INJ') return '/logos/injective.svg';
  if (sym === 'NTRN') return '/logos/neutron.svg';
  if (sym === 'OSMO') return '/logos/osmosis.svg';
  if (sym === 'ATOM') return '/logos/cosmos.svg';
  if (sym === 'SUI') return '/logos/sui.svg';
  if (sym === 'APT') return '/logos/aptos.svg';
  if (sym === 'TON') return '/logos/ton.svg';
  if (sym === 'TRX') return '/logos/tron.svg';
  return chainLogo;
}

function getBridgeProviderLogosHtml(pref) {
  const p = String(pref || '').toLowerCase();
  if (p === 'cctp' || p === 'circle_cctp') return `<img src="/logos/circle.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
  if (p === 'lifi') return `<img src="/logos/lifi.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
  if (p === 'relay') return `<img src="/logos/relay.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
  if (p === 'mayan' || p === 'mayan_swift') {
    return `<img src="/logos/mayan.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
  }
  if (p === 'debridge' || p === 'debridge_dln') {
    return `<img src="/logos/debridge.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
  }
  if (p === 'skip') {
    return `<img src="/logos/skip.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
  }
  return `<img src="/logos/relay.svg" width="14" height="14" alt="" class="chain-logo-xs" /><img src="/logos/lifi.svg" width="14" height="14" alt="" class="chain-logo-xs" />`;
}

function isTieredFeeMode() {
  return true;
}

function getActiveProtocolFeeBps() {
  return 0;
}

function getActiveFeeRecipientEvm() {
  return null;
}

function isProMode() {
  return uiMode === 'pro';
}

function syncWalletTools() {
  const button = document.getElementById('togglePreservationToolsBtn');
  const grid = document.getElementById('preservationToolsGrid');
  if (!button || !grid) return;
  const open = toolsVisible[uiMode];
  grid.classList.toggle('hidden', !open);
  button.setAttribute('aria-expanded', String(open));
  button.replaceChildren(createUiIcon('layers', 18), open ? 'Hide wallet tools' : 'Wallet tools');
}

function syncUiModeButtons() {
  document.documentElement.dataset.uiMode = uiMode;
  syncWalletTools();
  const routeSummary = document.getElementById('preservationStripHost');
  if (isProMode()) document.querySelector('.sweep-workspace').before(routeSummary);
  else document.getElementById('routeDetails').prepend(routeSummary);
  document.querySelectorAll('.ui-mode-btn[data-ui-mode]').forEach((btn) => {
    const isActive = btn.dataset.uiMode === uiMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  });
}

function initUiMode() {
  let saved = null;
  try {
    saved = window.localStorage?.getItem(UI_MODE_STORAGE_KEY);
  } catch {
    saved = null;
  }
  uiMode = saved === 'pro' ? 'pro' : 'lite';
  syncUiModeButtons();
}

function setUiMode(mode, { persist = true } = {}) {
  uiMode = mode === 'pro' ? 'pro' : 'lite';
  if (persist) {
    try {
      window.localStorage?.setItem(UI_MODE_STORAGE_KEY, uiMode);
    } catch {
      // ignore storage errors
    }
  }
  syncUiModeButtons();

  let needPlanRecompute = false;
  if (uiMode === 'lite') {
    document.getElementById('feeOptionsDrawer')?.classList.add('hidden');
    document.getElementById('unifiedWalletsBar')?.classList.add('hidden');
    if (executionMode !== 'direct') {
      executionMode = 'direct';
      document.querySelectorAll('.mode-opt[data-exec-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.execMode === executionMode);
      });
    }
    const burnEl = document.getElementById('burnToggle');
    if (burnEl && burnEl.checked) {
      burnEl.checked = false;
      needPlanRecompute = true;
    }
    if (currentScan?.assets) {
      for (const a of currentScan.assets) {
        if (a.action === 'BURN_ZERO_LIQUIDITY' && selectedAssetIds.has(a.id)) {
          selectedAssetIds.delete(a.id);
          needPlanRecompute = true;
        }
      }
    }
    if (PRO_ONLY_VIEWS.has(activeView)) {
      switchView('scanner', { replaceHistory: true });
    }
    if (PRO_ONLY_FILTERS.has(activeFilter)) {
      activeFilter = 'all';
      document.querySelectorAll('.filter-pill').forEach((b) => {
        b.classList.toggle('active', b.dataset.filter === 'all');
      });
    }
  }

  updateFamilyChrome();
  updateWalletButtons();
  if (needPlanRecompute && currentScan) {
    recomputePlan();
  } else if (currentScan && currentPlan) {
    renderAll();
  }
  const modal = document.getElementById('walletModalBackdrop');
  if (modal && !modal.classList.contains('hidden')) {
    renderWalletModalContent();
  }
}

let heroScenePromise = null;
let preservationPromise = null;
let preservationToolsPromise = null;
let familiesLoadedPromise = null;
let latestSolanaOverview = null;
let pendingBatchSummary = null;
let isPreparingOneClickBatch = false;
let solDestDebounceTimer = null;

function ensureFamiliesLoaded() {
  if (familiesLoadedPromise) return familiesLoadedPromise;
  familiesLoadedPromise = api('/api/families')
    .then((res) => {
      for (const f of res.families || []) {
        familyMetas[f.family] = f;
      }
      updateFamilyChrome();
      const modal = document.getElementById('walletModalBackdrop');
      if (modal && !modal.classList.contains('hidden')) {
        renderWalletModalContent();
      }
      return familyMetas;
    })
    .catch(() => {
      familiesLoadedPromise = null;
      return familyMetas;
    });
  return familiesLoadedPromise;
}

function ensurePreservationLoaded() {
  if (typeof document !== 'undefined' && !document.querySelector('link[data-turgalium-preservation-css]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = '/preservation.css?v=13';
    link.dataset.turgaliumPreservationCss = '1';
    document.head.appendChild(link);
  }
  if (preservationPromise) return preservationPromise;
  preservationPromise = import('./preservation.js?v=8')
    .then((mod) => {
      if (currentScan && !window.__turgaliumPreservation?.getLatest?.()) {
        window.__turgaliumPreservation?.runPreservationOptimization?.(currentScan);
      }
      return mod;
    })
    .catch((err) => {
      preservationPromise = null;
      throw err;
    });
  return preservationPromise;
}

function ensureHeroScene() {
  if (heroScene) return Promise.resolve(heroScene);
  if (heroScenePromise) return heroScenePromise;
  const stage = document.getElementById('turgaliumHeroCanvas');
  if (!stage) return Promise.resolve(null);
  heroScene = mountTurgaliumHeroSvg(stage);
  window.__turgaliumHeroScene = heroScene;
  if (document.getElementById('siteShell')?.classList.contains('hidden')) {
    heroScene?.setPaused(true);
  }
  heroScenePromise = Promise.resolve(heroScene);
  return heroScenePromise;
}

function ensurePreservationToolsLoaded() {
  if (preservationToolsPromise) return preservationToolsPromise;
  preservationToolsPromise = import('./preservation-tools.js?v=27')
    .then((mod) => {
      if (currentScan) {
        window.dispatchEvent(
          new CustomEvent('turgalium:scan-updated', { detail: { scanReport: currentScan, scan: currentScan } })
        );
      }
      if (latestSolanaOverview) {
        window.dispatchEvent(
          new CustomEvent('turgalium:solana-overview', { detail: latestSolanaOverview })
        );
      }
      dispatchTurgaliumBalanceUpdated();
      return mod;
    })
    .catch((err) => {
      preservationToolsPromise = null;
      throw err;
    });
  return preservationToolsPromise;
}

function parseHashView(rawHash) {
  const cleaned = String(rawHash || '').replace(/^#\/?/, '').trim().toLowerCase();
  if (!cleaned) return null;
  if (cleaned === 'sweep') return 'scanner';
  if (cleaned === 'burns' || cleaned === 'pipeline') return 'activity';
  if (cleaned === 'sol_yield' || cleaned === 'solyield') return 'sol-yield';
  if (cleaned === 'portfolio-simulator' || cleaned === 'simulator' || cleaned === 'monte-carlo') {
    return 'portfolio';
  }
  return VALID_VIEWS.has(cleaned) ? cleaned : null;
}

// A copied link initializes one view. New history entries shouldn't reuse
// its wallet or destination when a different tab is reloaded.
function navigationUrl() {
  const url = new URL(window.location.href);
  if (url.searchParams.has('view') || url.searchParams.has('wallet')) {
    for (const key of ['view', 'wallet', 'dest', 'agent', 'family', 'output', 'chains', 'note', 'principal', 'principalUsd']) {
      url.searchParams.delete(key);
    }
  }
  return url;
}

function dismissAgentHandoff() {
  const banner = document.getElementById('agentHandoffBanner');
  if (banner.classList.contains('hidden')) return;
  banner.classList.add('hidden');
  banner.replaceChildren();
  const url = navigationUrl();
  url.hash = document.getElementById('appShell').classList.contains('hidden') ? '' : activeView;
  window.history.replaceState(window.history.state, '', url);
}

function syncViewHistory(viewName, opts = {}) {
  if (typeof window === 'undefined' || !window.history || typeof window.history.pushState !== 'function') {
    return;
  }
  if (opts?.fromHistory || opts?.skipHistory) return;
  const appShell = document.getElementById('appShell');
  if (appShell && appShell.classList.contains('hidden')) return;
  const nextHash = `#${viewName}`;
  const currentHash = String(window.location.hash || '').trim().toLowerCase();
  const statePayload = { view: viewName, appOpen: true };
  try {
    if (opts?.replaceHistory) {
      let targetUrl = window.location.href;
      if (!opts?.preserveCurrentUrl) {
        const u = navigationUrl();
        u.hash = nextHash;
        targetUrl = u.toString();
      }
      window.history.replaceState(statePayload, '', targetUrl);
      return;
    }
    if (currentHash === nextHash) {
      if (window.history.state?.view !== viewName || !window.history.state?.appOpen) {
        window.history.replaceState(statePayload, '', window.location.href);
      }
      return;
    }
    const nextUrl = navigationUrl();
    nextUrl.hash = nextHash;
    window.history.pushState(statePayload, '', nextUrl.toString());
  } catch {
    // Ignore SecurityError in opaque/sandboxed origins
  }
}

function showWebsite(opts = {}) {
  viewRevision++;
  document.querySelector('.skip-to-content').href = '#top';
  const fromHistory = Boolean(opts && typeof opts === 'object' && opts.fromHistory === true);
  document.getElementById('siteShell').classList.remove('hidden');
  document.getElementById('appShell').classList.add('hidden');
  if (
    !fromHistory &&
    typeof window !== 'undefined' &&
    window.history &&
    typeof window.history.pushState === 'function' &&
    (window.location.hash || window.location.search)
  ) {
    try {
      const nextUrl = navigationUrl();
      nextUrl.hash = '';
      window.history.pushState({ view: null, appOpen: false }, '', nextUrl.toString());
    } catch {
      // Non-fatal in opaque origins
    }
  }
  ensureHeroScene().then((scene) => scene?.setPaused(false));
  window.scrollTo({ top: 0, behavior: 'instant' });
  window.dispatchEvent(new Event('resize'));
  renderBackgroundAgentUI();
  renderInflightBridgeBanner();
}

function normalizeViewName(rawView) {
  const v = String(rawView || 'scanner').trim().toLowerCase();
  if (v === 'sweep') return 'scanner';
  if (v === 'burns' || v === 'pipeline') return 'activity';
  if (v === 'sol_yield' || v === 'solyield') return 'sol-yield';
  if (v === 'portfolio-simulator' || v === 'simulator' || v === 'monte-carlo') return 'portfolio';
  return VALID_VIEWS.has(v) ? v : 'scanner';
}

const WALLET_SLEEVE_KEYS = ['stable_yield', 'sol_staking', 'jlp_fees', 'sol_loop'];
const STABLE_SLEEVE_SYMBOL_RE =
  /^(A(?:ETH|BASE|ARB|OPT|POL|AVAX|BNB|GNOSIS|LIN|SCR|MAN|BAS|SON)?|C|JL|KM|K|S|V|Y|W|PT-|YT-)?(USDC|USDT|DAI|USDS|PYUSD|USDE|FRAX|LUSD|GHO|CRVUSD|USDG|FDUSD|TUSD|BUSD|USDBC|EURC|USDY|OUSG|BUIDL|RLUSD|USD1|HYUSD|UXD|USDP|MUSD|USX)(\.E|V[23])?$/i;
const STABLE_SLEEVE_NAME_RE = /\b(USDC|USDT|DAI|USDS|PYUSD|USDE|FRAX|LUSD|GHO|CRVUSD|EURC|STABLE|DOLLAR)\b/i;
const JLP_LP_SLEEVE_SYMBOL_RE = /^(JLP|FLP|GLP|KLP|SLP|UNI-V[23]|CLMM|DLMM|ORCA-LP|RAY-LP|LP-)/i;
const LOOP_SLEEVE_HINT_RE = /\b(MULTIPLY|LOOP|LEVERAG|PERP\s*(?:LONG|SHORT)|BORROW)\b/i;
const LP_TYPE_HINT_RE = /\b(LP|LIQUIDITY|CLMM|DLMM|WHIRLPOOL|PERPS?\s*POOL|AMM\s*POOL)\b/i;

function roundSleevesToHundred(rawBuckets) {
  // Keep the same 0.1% precision as the simulator when handing off scanned balances.
  const largest = Math.max(...WALLET_SLEEVE_KEYS.map((k) => safeNum(rawBuckets[k])));
  if (largest <= 0) return null;
  const weights = WALLET_SLEEVE_KEYS.map((k) => Math.max(0, safeNum(rawBuckets[k])) / largest);
  const total = weights.reduce((acc, v) => acc + v, 0);

  const scaled = WALLET_SLEEVE_KEYS.map((key, i) => {
    const exact = (weights[i] / total) * 1000;
    const floored = Math.floor(exact);
    return { key, floored, frac: exact - floored };
  });
  let remainder = 1000 - scaled.reduce((acc, item) => acc + item.floored, 0);
  const byFrac = [...scaled].sort((a, b) => b.frac - a.frac);
  for (let i = 0; i < byFrac.length && remainder > 0; i += 1) {
    byFrac[i].floored += 1;
    remainder -= 1;
  }

  const out = { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0 };
  for (const item of scaled) {
    out[item.key] = item.floored / 10;
  }
  return out;
}

function normalizeWalletWeightsCandidate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const buckets = { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0 };
  let positiveSum = 0;
  for (const key of WALLET_SLEEVE_KEYS) {
    const val = Number(raw[key]);
    if (Number.isFinite(val) && val > 0) {
      buckets[key] = val;
      positiveSum += val;
    }
  }
  return positiveSum > 0 ? roundSleevesToHundred(buckets) : null;
}

function classifyHoldingToSleeve(item) {
  if (!item || typeof item !== 'object') return 'sol_staking';
  const symbol = String(item.symbol || '').trim();
  const underlyingSymbol = String(item.underlyingSymbol || '').trim();
  const name = String(item.name || '').trim();
  const category = String(item.category || '').trim().toLowerCase();
  const defiType = String(item.defiPositionType || '').trim();
  const hasDebt =
    safeNum(item.debtUsd) > 0 ||
    safeNum(item.aaveDebtUsd) > 0 ||
    safeNum(item.compoundDebtUsd) > 0 ||
    safeNum(item.defiDebtUsd) > 0 ||
    safeNum(item.ltvPct) > 0;

  if (hasDebt || LOOP_SLEEVE_HINT_RE.test(`${defiType} ${name} ${symbol}`)) {
    return 'sol_loop';
  }

  if (
    category === 'liquidity' ||
    Boolean(item.lpToken0Symbol || item.lpToken1Symbol || item.balancerPoolId) ||
    JLP_LP_SLEEVE_SYMBOL_RE.test(symbol) ||
    /\bJLP\b/i.test(name) ||
    LP_TYPE_HINT_RE.test(defiType)
  ) {
    return 'jlp_fees';
  }

  if (
    category === 'stablecoin' ||
    STABLE_SLEEVE_SYMBOL_RE.test(symbol) ||
    (underlyingSymbol && STABLE_SLEEVE_SYMBOL_RE.test(underlyingSymbol)) ||
    (category === 'lending' && STABLE_SLEEVE_NAME_RE.test(`${symbol} ${name}`))
  ) {
    return 'stable_yield';
  }

  return 'sol_staking';
}

function computeScannedWalletSleeves() {
  const buckets = { stable_yield: 0, sol_staking: 0, jlp_fees: 0, sol_loop: 0 };
  let totalClassifiedUsd = 0;

  const addHoldingUsd = (sleeve, usd) => {
    if (!Number.isFinite(usd) || usd <= 0) return;
    buckets[sleeve] += usd;
    totalClassifiedUsd += usd;
  };

  if (currentScan && Array.isArray(currentScan.assets)) {
    for (const asset of currentScan.assets) {
      if (!asset || typeof asset !== 'object') continue;
      if (
        asset.kind === 'dead_token' ||
        asset.honeypotSafe === false ||
        asset.action === 'BURN_ZERO_LIQUIDITY' ||
        asset.action === 'SKIP_HONEYPOT'
      ) {
        continue;
      }
      const hasDefiNet =
        asset.defiNetUsd !== null &&
        asset.defiNetUsd !== undefined &&
        Number.isFinite(Number(asset.defiNetUsd));
      const usd = hasDefiNet ? Math.max(0, Number(asset.defiNetUsd)) : Math.max(0, safeNum(asset.grossUsd));
      if (usd <= 0) continue;
      addHoldingUsd(classifyHoldingToSleeve(asset), usd);
    }
  }

  const monData = window.__turgaliumPreservationTools?.getState?.()?.monitorData || null;
  const solPositions =
    Array.isArray(monData?.positions) && monData.positions.length > 0
      ? monData.positions
      : Array.isArray(latestSolanaOverview?.monitor?.positions)
      ? latestSolanaOverview.monitor.positions
      : [];

  let solClassifiedUsd = 0;
  for (const pos of solPositions) {
    if (!pos || typeof pos !== 'object' || pos.frozen) continue;
    const hasNet =
      pos.netUsdValue !== null &&
      pos.netUsdValue !== undefined &&
      Number.isFinite(Number(pos.netUsdValue));
    const usd = hasNet ? Math.max(0, Number(pos.netUsdValue)) : Math.max(0, safeNum(pos.usdValue));
    if (usd <= 0) continue;
    addHoldingUsd(classifyHoldingToSleeve(pos), usd);
    solClassifiedUsd += usd;
  }

  if (solClassifiedUsd <= 0 && solanaBalances && typeof solanaBalances === 'object') {
    const usdcBal = Math.max(0, safeNum(solanaBalances.usdcBalance));
    if (usdcBal > 0) {
      addHoldingUsd('stable_yield', usdcBal);
    }
    const solBal = Math.max(0, safeNum(solanaBalances.solBalance));
    const solPrice =
      safeNum(solanaBalances.solPriceUsd) ||
      safeNum(monData?.summary?.solPriceUsd) ||
      safeNum(latestSolanaOverview?.summary?.solPriceUsd) ||
      safeNum(latestSolanaOverview?.balances?.solPriceUsd);
    if (solBal > 0 && solPrice > 0) {
      addHoldingUsd('sol_staking', solBal * solPrice);
    }
  }

  if (!Number.isFinite(totalClassifiedUsd) || totalClassifiedUsd <= 0) {
    return null;
  }
  return roundSleevesToHundred(buckets);
}

function getScannedPortfolioUsd() {
  let totalUsd = 0;
  const scanUsd = safeNum(currentScan?.totals?.grossUsd);
  const planUsd = safeNum(currentPlan?.totals?.netSolanaUsdc);
  const monUsd = safeNum(
    window.__turgaliumPreservationTools?.getState?.()?.monitorData?.summary?.totalUsd
  );
  if (scanUsd > 0) totalUsd += scanUsd;
  else if (planUsd > 0) totalUsd += planUsd;
  if (monUsd > 0 && Math.abs(monUsd - scanUsd) > 0.01) {
    totalUsd += monUsd;
  }
  return totalUsd >= 100 ? Math.round(totalUsd) : null;
}

function openApp(viewName = 'scanner', opts = {}) {
  const mapped = normalizeViewName(viewName);
  if (PRO_ONLY_VIEWS.has(mapped) && !isProMode()) {
    setUiMode('pro');
  }
  document.getElementById('introDialog')?.close();
  document.querySelector('.skip-to-content').href = '#appMain';
  document.getElementById('siteShell').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  heroScene?.setPaused(true);
  ensureFamiliesLoaded();
  ensurePreservationLoaded().catch(() => {});
  ensurePreservationToolsLoaded().catch(() => {});
  switchView(mapped, opts);
  renderInflightBridgeBanner();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function switchView(viewName, opts = {}) {
  const prevView = activeView;
  const mapped = normalizeViewName(viewName);
  viewRevision++;
  activeView = mapped;
  document.querySelectorAll('.app-tab').forEach((btn) => {
    const isMatch = btn.dataset.view === mapped;
    btn.classList.toggle('active', isMatch);
    btn.setAttribute('aria-selected', String(isMatch));
    btn.tabIndex = isMatch ? 0 : -1;
  });
  document.querySelectorAll('.view-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `view-${mapped}`);
  });
  syncViewHistory(mapped, opts);
  if (mapped === 'portfolio') {
    const explicitPrincipal = Number(opts?.principalUsd);
    const principalUsd =
      Number.isFinite(explicitPrincipal) && explicitPrincipal >= 100
        ? Math.round(explicitPrincipal)
        : getScannedPortfolioUsd();
    const explicitWeights = normalizeWalletWeightsCandidate(opts?.walletWeights);
    const walletWeights = explicitWeights || computeScannedWalletSleeves();
    const portfolioOpts = {
      ...(principalUsd ? { principalUsd } : {}),
      ...(walletWeights ? { walletWeights } : {}),
      source: opts?.source || 'tab',
      fromSwitchView: true,
    };
    if (typeof window.TurgaliumPortfolioStudio?.open === 'function') {
      if (window.__turgaliumPendingPortfolioOpts) {
        delete window.__turgaliumPendingPortfolioOpts;
      }
      if (!isOpeningPortfolioStudio) {
        isOpeningPortfolioStudio = true;
        try {
          window.TurgaliumPortfolioStudio.open(portfolioOpts);
        } catch {
          // Non-fatal if studio finishes initializing asynchronously
        } finally {
          isOpeningPortfolioStudio = false;
        }
      }
    } else {
      window.__turgaliumPendingPortfolioOpts = portfolioOpts;
      window.dispatchEvent(
        new CustomEvent('turgalium:open-portfolio', {
          detail: portfolioOpts,
        })
      );
    }
  }
  if (mapped === 'sol-yield') {
    ensurePreservationToolsLoaded()
      .then(() => {
        window.dispatchEvent(new CustomEvent('turgalium:open-sol-yield'));
      })
      .catch(() => {});
  }
  if (mapped === 'ai') syncZeroKeyAiFromAppState();
  if (mapped === 'contract' && !contractData) loadContract();
  if (mapped === 'agents') loadAgentsAndPlugins();
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(
      new CustomEvent('turgalium:view-changed', {
        detail: { view: mapped, previousView: prevView, source: opts?.source || 'tab' },
      })
    );
  }
  renderBackgroundAgentUI();
  syncMobileStickySweepBar();
}

window.showWebsite = showWebsite;
window.openApp = openApp;
window.switchView = switchView;
window.setUiMode = setUiMode;
window.getScannedPortfolioUsd = getScannedPortfolioUsd;
window.computeScannedWalletSleeves = computeScannedWalletSleeves;

function getEffectivePlanFinancials() {
  const t = currentPlan?.totals;
  if (!t) {
    return {
      useTiered: isTieredFeeMode(),
      tieredInfo: computeTieredPreservationFee(0),
      effectiveProtocolFeeUsd: 0,
      effectiveNetUsdc: 0,
      effectiveNetSol: 0,
    };
  }
  const useTiered = isTieredFeeMode();
  const grossUsd = safeNum(t.grossUsd);
  const tieredInfo = computeTieredPreservationFee(grossUsd);
  const hasLegs = Array.isArray(currentPlan?.legs) && currentPlan.legs.length > 0;
  const effectiveProtocolFeeUsd = useTiered && hasLegs ? tieredInfo.feeUsd : safeNum(t.protocolFeeUsd);
  const effectiveNetUsdc =
    useTiered && hasLegs
      ? Math.max(0, Number((safeNum(t.netSolanaUsdc) + safeNum(t.protocolFeeUsd) - tieredInfo.feeUsd).toFixed(2)))
      : safeNum(t.netSolanaUsdc);
  const solPrice =
    safeNum(currentScan?.totals?.solPriceUsd) ||
    (safeNum(t.netSolanaSol) > 0 ? safeNum(t.netSolanaUsdc) / safeNum(t.netSolanaSol) : 70);
  const effectiveNetSol = solPrice > 0 ? effectiveNetUsdc / solPrice : safeNum(t.netSolanaSol);
  return {
    useTiered,
    tieredInfo,
    effectiveProtocolFeeUsd,
    effectiveNetUsdc,
    effectiveNetSol,
  };
}

function dispatchTurgaliumBalanceUpdated() {
  if (typeof window === 'undefined' || typeof CustomEvent !== 'function') return;
  const solDest = document.getElementById('solanaDestInput')?.value.trim() || '';
  const connectedSol = getConnectedSolanaAddress();
  const fin = getEffectivePlanFinancials();
  window.dispatchEvent(
    new CustomEvent('turgalium:balance-updated', {
      detail: {
        solanaUsdc: safeNum(solanaBalances?.usdcBalance),
        solBalance: safeNum(solanaBalances?.solBalance),
        projectedSweepUsdc: fin.effectiveNetUsdc,
        solanaWallet: isValidSolanaBase58(solDest) ? solDest : '',
        connectedSolanaWallet: connectedSol || '',
        walletConnected: Boolean(connectedSol),
      },
    })
  );
}

function applySolanaOverviewPayload(overview, solDest) {
  const badge = document.getElementById('solanaLiveBalanceBadge');
  if (!overview || typeof overview !== 'object') return;
  latestSolanaOverview = overview;
  const bal = overview.balances || overview;
  if (bal && (bal.usdcBalance !== undefined || bal.solBalance !== undefined)) {
    solanaBalances = bal;
  }
  if (badge) {
    if (overview.rpcUnavailable && !solanaBalances) {
      badge.textContent = 'Valid Solana destination (RPC busy)';
    } else if (solanaBalances) {
      const dustCount = Array.isArray(overview.dust?.dustAccounts)
        ? overview.dust.dustAccounts.length
        : 0;
      const dustNote = dustCount > 0 ? ` · ${dustCount} SPL dust` : '';
      badge.textContent = `${safeNum(solanaBalances.usdcBalance).toFixed(2)} USDC · ${safeNum(solanaBalances.solBalance).toFixed(3)} SOL on Solana${dustNote}`;
    } else if (solDest) {
      badge.textContent = 'Valid Solana destination';
    }
  }
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('turgalium:solana-overview', { detail: overview }));
  }
  dispatchTurgaliumBalanceUpdated();
}

async function refreshSolanaBalance({ refresh = false } = {}) {
  const seq = ++solBalSeq;
  const solDest = document.getElementById('solanaDestInput')?.value.trim() || '';
  const badge = document.getElementById('solanaLiveBalanceBadge');
  syncDestinationUiState();

  if (!solDest) {
    solanaBalances = null;
    latestSolanaOverview = null;
    if (badge) badge.textContent = '';
    dispatchTurgaliumBalanceUpdated();
    return;
  }
  if (!isValidSolanaBase58(solDest)) {
    solanaBalances = null;
    latestSolanaOverview = null;
    if (badge) badge.textContent = 'Invalid Solana address';
    dispatchTurgaliumBalanceUpdated();
    return;
  }

  ensurePreservationToolsLoaded().catch(() => {});

  try {
    const overview = await api('/api/solana/overview', {
      method: 'POST',
      body: JSON.stringify({
        address: solDest,
        dustMaxUsd: 50,
        dustOutputAsset: outputAsset,
        ...(refresh ? { refresh: true } : {}),
      }),
    });
    if (seq !== solBalSeq) return;
    applySolanaOverviewPayload(overview, solDest);
    return;
  } catch (overviewErr) {
    if (seq !== solBalSeq) return;
    const isInvalid = String(overviewErr?.message || '').toLowerCase().includes('invalid');
    if (isInvalid) {
      solanaBalances = null;
      if (badge) badge.textContent = 'Invalid Solana address';
      dispatchTurgaliumBalanceUpdated();
      return;
    }
    // Graceful fallback to lightweight balance endpoint
    try {
      const refreshQs = refresh ? '&refresh=1' : '';
      const res = await api(`/api/solana/balance?address=${encodeURIComponent(solDest)}${refreshQs}`);
      if (seq !== solBalSeq) return;
      solanaBalances = res;
      if (badge) {
        badge.textContent = `${safeNum(solanaBalances.usdcBalance).toFixed(2)} USDC · ${safeNum(solanaBalances.solBalance).toFixed(3)} SOL on Solana`;
      }
      dispatchTurgaliumBalanceUpdated();
    } catch (err) {
      if (seq !== solBalSeq) return;
      const isBadAddr = String(err?.message || '').toLowerCase().includes('invalid');
      if (badge) {
        badge.textContent = isBadAddr
          ? 'Invalid Solana address'
          : 'Valid Solana destination (RPC busy)';
      }
      dispatchTurgaliumBalanceUpdated();
    }
  }
}

function estimateChainCallCounts() {
  if (!currentScan) return { totalCalls: 0, totalChains: 0, popupsSaved: 0, perChain: new Map() };
  const perChain = new Map();
  const chosen = currentScan.assets.filter(
    (a) => selectedAssetIds.has(a.id) && a.action !== 'SKIP_HONEYPOT' && a.action !== 'SKIP_UNPRICED'
  );
  for (const a of chosen) {
    const entry = perChain.get(a.chain) || { assets: [], estCalls: 0, permit2Count: 0, eip2612Count: 0 };
    entry.assets.push(a);
    if (a.action === 'WITHDRAW_AND_BRIDGE' && a.underlyingSymbol === 'USDC') entry.estCalls += 3;
    else if (a.action === 'BURN_ZERO_LIQUIDITY' || a.address === 'native') entry.estCalls += 1;
    else entry.estCalls += 2;
    if (a.permit2Approved) entry.permit2Count += 1;
    if (a.eip2612Supported) entry.eip2612Count += 1;
    perChain.set(a.chain, entry);
  }
  const totalChains = perChain.size;
  let totalCalls = 0;
  for (const v of perChain.values()) totalCalls += v.estCalls;
  return {
    totalCalls,
    totalChains,
    popupsSaved: Math.max(0, totalCalls - totalChains),
    perChain,
  };
}

function getActiveSourceWallet() {
  return getConnectedFamilyWallet(activeFamily);
}

function setTabCount(badge, count) {
  if (!badge) return;
  badge.textContent = String(count);
  badge.hidden = count === 0;
}

function renderScanPrompt() {
  const meta = familyMetas[activeFamily];
  const family = meta?.shortLabel || activeFamily.toUpperCase();
  const count = meta?.chains?.length;
  const source = document.getElementById('sourceSummaryText');
  source.textContent = count > 1 ? `${count} ${family} networks` : `${family} wallet scan`;
  document.getElementById('assetListBody').replaceChildren();
  document.getElementById('scanSourceIcon').src = getFamilyLogoPath(activeFamily);
  document.querySelector('.scan-output').src = outputLogo();
  document.getElementById('scanOutputLabel').textContent = outputAsset;
}

function outputLogo() {
  return outputAsset === 'SOL' ? '/logos/solana.svg' : '/logos/usdc.svg';
}

function syncOutputSelection() {
  document.querySelectorAll('.seg-opt[data-out-asset]').forEach((button) => {
    const selected = button.dataset.outAsset === outputAsset;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  if (!currentScan) {
    const sol = outputAsset === 'SOL';
    document.getElementById('scanOutputLabel').textContent = outputAsset;
    document.getElementById('payoutAssetLogo').src = outputLogo();
    const preview = document.querySelector('.scan-output');
    if (preview) preview.src = outputLogo();
    document.getElementById('kpiNetUsdc').textContent = sol ? '0.00 SOL' : '$0.00';
  }
}

function renderEmptyScanState() {
  renderScanPrompt();
  syncReceiptButton();
  const badge = document.getElementById('scanModeBadge');
  if (badge) {
    badge.textContent = 'Live RPC';
    badge.classList.remove('is-live');
  }
  const tabLegEl = document.getElementById('tabLegCount');
  setTabCount(tabLegEl, 0);
  const tabBurnEl = document.getElementById('tabBurnCount');
  if (tabBurnEl) {
    const activeJobsCount = backgroundJobs.filter((j) => j.status === 'active').length;
    setTabCount(tabBurnEl, activeJobsCount);
  }
  document.getElementById('defiDetailsBtn').hidden = true;
  const defiPanel = document.getElementById('defiUnwindPanel');
  if (defiPanel) defiPanel.classList.add('hidden');
  const defiGroups = document.getElementById('defiProtocolGroups');
  if (defiGroups) defiGroups.innerHTML = '';
  const chainFilterBar = document.getElementById('chainFilterBar');
  if (chainFilterBar) chainFilterBar.innerHTML = '';
  const chainQueueList = document.getElementById('chainQueueList');
  if (chainQueueList) chainQueueList.innerHTML = '';
  syncOutputSelection();
  const subEl = document.getElementById('kpiNetSub');
  if (subEl) subEl.textContent = 'Estimate available after scanning';
  const selTextEl = document.getElementById('summarySelectedText');
  if (selTextEl) selTextEl.textContent = '0 assets (0 chains)';
  const fromSumEl = document.getElementById('sweepFromSummary');
  if (fromSumEl) fromSumEl.textContent = '0 assets (0 chains)';
  const liteCostEl = document.getElementById('summaryLiteCostText');
  if (liteCostEl) liteCostEl.textContent = 'After scan';
  const gasEl = document.getElementById('summaryGasText');
  if (gasEl) gasEl.textContent = '$0.00 · 1 click / chain';
  const feeEl = document.getElementById('summaryFeeText');
  if (feeEl) {
    feeEl.textContent = '0% · Free (MIT)';
  }
  const burnCount = document.getElementById('burnManifestCount');
  if (burnCount) burnCount.textContent = '0 tokens';
  const burnBody = document.getElementById('burnTableBody');
  if (burnBody) {
    burnBody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:28px; color:var(--ink-3);">Scan a wallet to detect zero-liquidity or honeypot tokens.</td></tr>`;
  }
  const svgHost = document.getElementById('convergenceSvgHost');
  if (svgHost) svgHost.innerHTML = '';
  renderPreSignProofCard(null);
  updateWalletButtons();
  dispatchTurgaliumBalanceUpdated();
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('turgalium:scan-cleared', { detail: { family: activeFamily } }));
  }
}

function updateFamilyChrome() {
  const picker = document.getElementById('sourceFamily');
  if (!picker.options.length) {
    for (const pill of document.querySelectorAll('#familyBar [data-family]')) {
      picker.add(new Option(pill.querySelector('span').textContent, pill.dataset.family));
    }
  }
  picker.value = activeFamily;
  document.getElementById('familyIcon').src = getFamilyLogoPath(activeFamily);
  const meta = familyMetas[activeFamily];
  document.querySelectorAll('.family-pill[data-family]').forEach((btn) => {
    const fam = btn.dataset.family;
    const isActive = fam === activeFamily;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
    btn.tabIndex = isActive ? 0 : -1;
    const fMeta = fam ? familyMetas[fam] : null;
    const countEl = btn.querySelector('.family-count');
    if (countEl && fMeta && Array.isArray(fMeta.chains) && fMeta.chains.length > 0) {
      countEl.textContent = String(fMeta.chains.length);
    }
  });
  const appIn = document.getElementById('appEvmInput');
  if (appIn) {
    appIn.placeholder = activeFamily === 'evm'
      ? 'Address or .eth name'
      : `${meta?.shortLabel || activeFamily.toUpperCase()} wallet address`;
  }
  if (!currentScan && !document.getElementById('appScanBtn').disabled) renderScanPrompt();
  const proofBtn = document.getElementById('verifyProofBtn');
  if (proofBtn) {
    proofBtn.textContent =
      activeFamily === 'evm'
        ? 'Simulate before signing'
        : `Simulate ${meta?.shortLabel || activeFamily.toUpperCase()} before signing`;
  }
  updateWalletButtons();
}

function getScanAddressForSession(family, session) {
  if (!session) return null;
  if (family === 'cosmos' && session.addressesByChain) {
    const multiAddrs = Array.from(new Set(Object.values(session.addressesByChain).filter(Boolean)));
    if (multiAddrs.length > 1) return multiAddrs.join(',');
  }
  return session.address || null;
}

function setScanBusy(busy) {
  heroScene?.setActive(busy);
  const hero = document.getElementById('heroScanBtn');
  hero.disabled = busy;
  if (busy) hero.setAttribute('aria-busy', 'true');
  else hero.removeAttribute('aria-busy');
  const button = document.getElementById('appScanBtn');
  button.disabled = busy;
  button.textContent = busy ? 'Scanning…' : 'Scan';
}

function discardSourceResults() {
  // Also invalidate responses already waiting on hydration or a plan.
  scanSeq++;
  planSeq++;
  setScanBusy(false);
  currentScan = null;
  currentPlan = null;
  selectedAssetIds.clear();
  batchRescuedDustIds.clear();
  lastDustPlan = null;
  defiStepperState = null;
  clearOneClickSweepSummary();
  renderStepHooksStrip();
  renderDustStrategyBanner();
  renderEmptyScanState();
}

function selectFamily(family, { autoScanConnected = true } = {}) {
  const next = family || 'evm';
  selectedMoveFamily = next === 'aptos' || next === 'sui' ? next : '';
  if (next !== activeFamily) {
    activeFamily = next;
    dismissAgentHandoff();
    const source = document.getElementById('appEvmInput');
    if (!selectedMoveFamily || detectAddressFamily(source.value, next) !== next) {
      source.value = '';
      document.getElementById('heroWalletInput').value = '';
    }
    discardSourceResults();
  }
  ensureFamiliesLoaded();
  // Default to Direct conversion mode across all families (matches Rabby/EVM UX; users can still toggle Gasless)
  executionMode = 'direct';
  document.querySelectorAll('.mode-opt[data-exec-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.execMode === executionMode);
  });
  updateFamilyChrome();
  const connected = getConnectedFamilyWallet(activeFamily);
  const scanAddr = getScanAddressForSession(activeFamily, connected);
  if (autoScanConnected && scanAddr) {
    runScan({ address: scanAddr, family: activeFamily, autoOpen: false });
  }
}

function findPrimaryFlashUnwindCandidate() {
  if (!currentScan || !Array.isArray(currentScan.assets)) return null;
  let best = null;
  for (const a of currentScan.assets) {
    if (!isDefiAsset(a)) continue;
    const norm = normalizeDefiPosition(a, outputAsset);
    if (
      norm.category === 'debt_guard' &&
      !norm.isReady &&
      /aave|neverland|hyperlend|hypurrfi|spark|seamless|lendle|zerolend|kinza|radiant|tydro|compound|venus|benqi|moonwell|mendi|morpho/i.test(
        String(a.protocol || norm.protocolGroup || '')
      )
    ) {
      const gross = safeNum(a.grossUsd);
      if (!best || gross > best.grossUsd) {
        const s = String(a.protocol || norm.protocolGroup || '').toLowerCase();
        const protocolFamily = s.includes('aave v2')
          ? 'aave_v2'
          : s.includes('compound v2') || s.includes('venus') || s.includes('benqi') || s.includes('moonwell') || s.includes('mendi')
          ? 'compound_v2'
          : s.includes('compound')
          ? 'compound_v3'
          : s.includes('morpho')
          ? 'morpho_blue'
          : 'aave_v3';
        best = {
          asset: a,
          chain: a.chain,
          poolAddress: a.protocolAddress || undefined,
          protocolFamily,
          protocolName: norm.protocolGroup || a.protocol || 'Lending Pool',
          grossUsd: gross,
        };
      }
    }
  }
  return best;
}

function updateWalletButtons() {
  const srcSession = getActiveSourceWallet();
  const srcAddr = srcSession?.address || null;
  const walletName = srcSession?.walletName || null;
  const solAddr = getConnectedSolanaAddress();
  const caps = getWalletBatchCapabilities();
  const stats = estimateChainCallCounts();
  const meta = familyMetas[activeFamily];
  const famShort = meta?.shortLabel || (activeFamily === 'evm' ? 'EVM' : activeFamily.toUpperCase());

  const evmBtn = document.getElementById('connectEvmBtn');
  const solBtn = document.getElementById('connectSolBtn');
  const hasConnection = Boolean(srcAddr || solAddr);
  const heroBtn = document.querySelector('#heroConnectBtn span');
  const ctaBtn = document.getElementById('runLiveQueueBtn');
  const ctaNote = document.getElementById('sweepCtaNote');

  if (evmBtn && !hasConnection) {
    evmBtn.replaceChildren(createUiIcon('wallet', 18), 'Wallet');
    evmBtn.classList.remove('connected');
  } else if (evmBtn) {
    const shortName = walletName ? walletName.split(' ')[0] : famShort;
    const logo = srcAddr ? getWalletLogoPath(walletName) : getFamilyLogoPath(activeFamily);
    const darkCls = needsDarkLogoBacking(logo) ? ' logo-dark-backing' : '';
    const label = srcAddr
      ? `<span class="wallet-provider">${escapeHtml(shortName)}: </span>${escapeHtml(shortAddr(srcAddr))}`
      : escapeHtml(`Connect ${famShort}`);
    evmBtn.innerHTML = `<img src="${escapeHtml(logo)}" alt="" class="btn-logo${darkCls}" /><span>${label}</span>`;
    evmBtn.classList.toggle('connected', Boolean(srcAddr));
  }
  if (solBtn) {
    solBtn.hidden = !hasConnection;
    const solFull = getConnectedSolanaWalletName();
    const solName = solFull?.split(' ')[0] || 'SOL';
    const logo = solAddr ? getWalletLogoPath(solFull || 'Phantom') : '/logos/solana.svg';
    const darkCls = needsDarkLogoBacking(logo) ? ' logo-dark-backing' : '';
    const label = solAddr
      ? `<span class="wallet-provider">${escapeHtml(solName)}: </span>${escapeHtml(shortAddr(solAddr))}`
      : 'Connect Solana';
    solBtn.innerHTML = `<img src="${escapeHtml(logo)}" alt="" class="btn-logo${darkCls}" /><span>${label}</span>`;
    solBtn.classList.toggle('connected', Boolean(solAddr));
  }
  if (heroBtn) {
    heroBtn.textContent = srcAddr
      ? `${walletName || 'Wallet'} · ${shortAddr(srcAddr)}`
      : solAddr ? `Solana · ${shortAddr(solAddr)}` : 'Connect wallet';
  }
  const sourceButton = document.querySelector('[data-connect-source] span');
  sourceButton.textContent = srcAddr ? shortAddr(srcAddr) : 'Connect wallet';

  const flashCandidate = findPrimaryFlashUnwindCandidate();
  const fin = getEffectivePlanFinancials();
  const amtStr =
    outputAsset === 'SOL'
      ? fin.effectiveNetSol > 0
        ? `${fin.effectiveNetSol.toFixed(2)} SOL`
        : ''
      : fin.effectiveNetUsdc > 0
      ? fmtUsd(fin.effectiveNetUsdc)
      : '';

  if (ctaBtn) {
    const n = currentPlan ? currentPlan.legs.length : 0;
    ctaBtn.dataset.autopilotAction = 'sweep';
    if (n === 0 && flashCandidate && !isPreparingOneClickBatch && !isSweepQueueRunning) {
      ctaBtn.textContent = `Flash Unwind ${fmtUsd(flashCandidate.grossUsd)} ($0 Upfront)`;
      ctaBtn.disabled = false;
      ctaBtn.dataset.autopilotAction = 'flash_unwind';
    } else if (n === 0) {
      ctaBtn.textContent = 'Select assets to sweep';
      ctaBtn.disabled = true;
    } else if (isPreparingOneClickBatch) {
      ctaBtn.textContent = 'Preparing 1-Click Sweep…';
      ctaBtn.disabled = true;
    } else if (isSweepQueueRunning) {
      ctaBtn.textContent = 'Sweep in progress…';
      ctaBtn.disabled = true;
    } else if (!srcAddr) {
      ctaBtn.textContent = isProMode()
        ? `Connect ${famShort} Wallet to Sweep (${n} ${n === 1 ? 'Chain' : 'Chains'})`
        : `Connect ${famShort} to sweep`;
      ctaBtn.disabled = false;
    } else if (pendingBatchSummary) {
      const sigs = Math.max(1, safeInt(pendingBatchSummary.batch?.totalSignatures || n));
      ctaBtn.textContent = `Confirm & Sign Sweep (${sigs} ${sigs === 1 ? 'sig' : 'sigs'})`;
      ctaBtn.disabled = false;
    } else if (!isProMode()) {
      ctaBtn.textContent = `Sweep to Solana · ${n} ${n === 1 ? 'chain' : 'chains'}`;
      ctaBtn.disabled = false;
    } else if (executionMode === 'gasless') {
      ctaBtn.textContent = amtStr
        ? `Gasless Sweep ${amtStr} (${n} ${n === 1 ? 'Chain' : 'Chains'})`
        : `1-Click Gasless Sweep (${n} ${n === 1 ? 'Chain' : 'Chains'})`;
      ctaBtn.disabled = false;
    } else {
      ctaBtn.textContent = amtStr
        ? `Sweep ${amtStr} (${n} ${n === 1 ? 'Chain' : 'Chains'})`
        : `1-Click Sweep (${n} ${n === 1 ? 'Chain' : 'Chains'})`;
      ctaBtn.disabled = false;
    }
  }
  if (ctaNote) {
    const n = currentPlan ? currentPlan.legs.length : 0;
    if (n === 0 && flashCandidate) {
      ctaNote.textContent = `Clears active borrow on ${flashCandidate.protocolName} atomically with $0 upfront`;
    } else if (!isProMode()) {
      ctaNote.textContent = '0% protocol fee';
    } else if (activeFamily !== 'evm' && meta?.gasSponsorshipMechanism) {
      ctaNote.textContent = meta.gasSponsorshipMechanism;
    } else if (executionMode === 'gasless') {
      ctaNote.textContent = `$0 native gas required · 1 off-chain Permit2 / EIP-7702 signature · gas paid from fee`;
    } else if (srcAddr && caps.probed && caps.anySupported) {
      ctaNote.textContent = `EIP-5792 armed · 1 click per chain (${stats.popupsSaved} popups saved) · settles in background`;
    } else if (srcAddr && caps.probed && !caps.anySupported) {
      ctaNote.textContent = `EOA detected · switch to Gasless 1-Sig for 1 signature & $0 gas, or sign sequentially`;
    } else {
      ctaNote.textContent = `1 confirmation per chain · settles automatically in the background`;
    }
  }
  syncMobileStickySweepBar();
}

let primaryCtaInView = true;
let scanSeq = 0;

function syncMobileStickySweepBar() {
  const bar = document.getElementById('mobileStickySweepBar');
  if (!bar) return;
  const appVisible = !document.getElementById('appShell')?.classList.contains('hidden');
  const isScanner = activeView === 'scanner';
  const isNarrow = typeof window !== 'undefined' && window.innerWidth <= 720;
  const legs = currentPlan?.legs || [];
  const ctaBtn = document.getElementById('runLiveQueueBtn');
  const shouldShow =
    appVisible && isScanner && isNarrow && legs.length > 0 && !primaryCtaInView && Boolean(ctaBtn);
  bar.classList.toggle('hidden', !shouldShow);
  if (!shouldShow) return;
  const fin = getEffectivePlanFinancials();
  const valEl = document.getElementById('mobileStickySweepVal');
  const subEl = document.getElementById('mobileStickySweepSub');
  const btnEl = document.getElementById('mobileStickySweepBtn');
  if (valEl) valEl.textContent = fmtUsd(fin.effectiveNetUsdc);
  if (subEl) {
    const assetCount = selectedAssetIds.size;
    subEl.textContent = `${assetCount} ${assetCount === 1 ? 'asset' : 'assets'} · ${legs.length} ${legs.length === 1 ? 'chain' : 'chains'} · 0% fee`;
  }
  if (btnEl && ctaBtn) {
    btnEl.textContent = isPreparingOneClickBatch
      ? 'Preparing…'
      : isSweepQueueRunning
      ? 'Sweeping…'
      : pendingBatchSummary
      ? 'Confirm Sweep'
      : `1-Click Sweep (${legs.length})`;
    btnEl.disabled = Boolean(ctaBtn.disabled);
  }
}

async function runScan({
  address = null,
  presetId = null,
  family = null,
  chains = null,
  refresh = false,
  autoOpen = false,
} = {}) {
  const cleanAddr = String(address || '').trim();
  const cleanPreset = String(presetId || '').trim();
  if (!cleanAddr && !cleanPreset) {
    showToast('Enter a wallet address to scan.');
    return;
  }
  const seq = ++scanSeq;
  planSeq++;
  const startView = viewRevision;
  const mayOpen = () => autoOpen && seq === scanSeq && startView === viewRevision;
  setScanBusy(true);
  const scanBtn = document.getElementById('appScanBtn');
  clearOneClickSweepSummary();
  const isSwitchingWallet =
    !currentScan ||
    (cleanAddr && currentScan.walletAddress && currentScan.walletAddress.toLowerCase() !== cleanAddr.toLowerCase());
  if (isSwitchingWallet && !refresh) {
    const assetBody = document.getElementById('assetListBody');
    if (assetBody) {
      assetBody.innerHTML = Array.from({ length: 4 })
        .map(
          () =>
            '<div class="asset-row is-skeleton"><span class="sol-mon-skel sol-mon-skel-chk"></span><div class="asset-row-id"><span class="sol-mon-skel sol-mon-skel-avatar"></span><div class="sol-mon-skel-col"><span class="sol-mon-skel sol-mon-skel-md"></span><span class="sol-mon-skel sol-mon-skel-sm"></span></div></div><span class="sol-mon-skel sol-mon-skel-val"></span><span class="sol-mon-skel sol-mon-skel-tag"></span></div>'
        )
        .join('');
    }
  }
  const badge = document.getElementById('scanModeBadge');
  const rawSolDest = document.getElementById('solanaDestInput')?.value.trim() || '';
  const hasValidDest = Boolean(rawSolDest && isValidSolanaBase58(rawSolDest));
  const usePermit2Batch = Boolean(document.getElementById('permit2Toggle')?.checked ?? true);
  const includeBurns = Boolean(document.getElementById('burnToggle')?.checked ?? false);
  const bridgePreference = getActiveBridgePreference();

  const applyScannedReport = (scan) => {
    currentScan = scan;
    for (const btn of document.querySelectorAll('.result-disclosure')) btn.setAttribute('aria-expanded', 'false');
    batchRescuedDustIds.clear();
    lastDustPlan = null;
    renderDustStrategyBanner();
    if (scan.family && scan.family !== activeFamily) {
      activeFamily = scan.family;
    }
    updateFamilyChrome();
    activeChainFilter = 'all';
    defiStepperState = null;
    renderPreSignProofCard(null);
    clearOneClickSweepSummary();

    selectedAssetIds = new Set(
      currentScan.assets.filter((a) => a.selectedByDefault).map((a) => a.id)
    );

    const appIn = document.getElementById('appEvmInput');
    if (appIn) appIn.value = currentScan.walletAddress;
    if (cleanAddr || cleanPreset) {
      const heroIn = document.getElementById('heroWalletInput');
      if (heroIn) heroIn.value = currentScan.walletAddress;
    }
  };

  // Instant (<2ms) browser SWR snapshot render for returning wallets while fresh RPC revalidates in parallel
  let renderedClientSwr = false;
  if (!refresh && cleanAddr && !cleanPreset) {
    const swrSnap = readClientHydrateSnapshot(family || activeFamily, cleanAddr);
    if (swrSnap && swrSnap.scan && swrSnap.plan) {
      renderedClientSwr = true;
      applyScannedReport(swrSnap.scan);
      if (hasValidDest && swrSnap.solanaOverview) {
        applySolanaOverviewPayload(swrSnap.solanaOverview, rawSolDest);
      } else if (hasValidDest && swrSnap.solanaBalances) {
        solanaBalances = swrSnap.solanaBalances;
      }
      currentPlan = {
        ...swrSnap.plan,
        solanaDestination: hasValidDest ? rawSolDest : '',
      };
      if (badge) {
        badge.textContent = 'Instant · <1ms · syncing…';
        badge.classList.toggle('is-live', currentScan.mode === 'live_rpc');
      }
      renderAll();
      if (mayOpen()) openApp('scanner');
    }
  }

  try {
    // Ensure preservation.js fetch observer is installed before hydrate/scan fires so it consumes hydrated.preservation directly
    await ensurePreservationLoaded().catch(() => {});
    if (seq !== scanSeq) return;
    // 1-round-trip hydration via POST /api/workspace/hydrate (scan + plan + preservation + Solana overview)
    let hydrated = null;
    let fallbackToScan = false;
    try {
      const hydrateBody = {
        ...(cleanPreset ? { presetId: cleanPreset } : { address: cleanAddr }),
        family: family || activeFamily,
        ...(Array.isArray(chains) && chains.length ? { chains } : {}),
        ...(refresh ? { refresh: true } : {}),
        ...(hasValidDest ? { solanaDestination: rawSolDest } : {}),
        outputAsset,
        bridgePreference,
        usePermit2Batch,
        includeBurns,
        includePreservation: true,
        includeSolanaOverview: hasValidDest,
      };
      let hydrateCacheHeader = '';
      const hydrateRes = await fetch('/api/workspace/hydrate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hydrateBody),
      });
      if (hydrateRes.ok) {
        hydrateCacheHeader = String(hydrateRes.headers?.get?.('x-turgalium-cache') || '').toUpperCase();
        hydrated = await hydrateRes.json();
        if (hydrated && typeof hydrated === 'object' && hydrateCacheHeader) {
          hydrated.__cacheHeader = hydrateCacheHeader;
        }
      } else if (hydrateRes.status === 404 || hydrateRes.status === 405 || hydrateRes.status === 501) {
        fallbackToScan = true;
      } else {
        const errData = await hydrateRes.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${hydrateRes.status}`);
      }
    } catch (hydrateErr) {
      if (!fallbackToScan && !(hydrateErr instanceof TypeError)) {
        throw hydrateErr;
      }
      fallbackToScan = true;
    }

    if (seq !== scanSeq) return;

    if (hydrated && hydrated.scan && hydrated.plan) {
      applyScannedReport(hydrated.scan);

      if (hydrated.solanaOverview) {
        applySolanaOverviewPayload(hydrated.solanaOverview, rawSolDest);
      } else if (hydrated.solanaBalances) {
        solanaBalances = hydrated.solanaBalances;
        const solBadge = document.getElementById('solanaLiveBalanceBadge');
        if (solBadge) {
          solBadge.textContent = `${safeNum(solanaBalances.usdcBalance).toFixed(2)} USDC · ${safeNum(solanaBalances.solBalance).toFixed(3)} SOL on Solana`;
        }
      }

      if (badge) {
        const totalMs =
          typeof hydrated.timingMs === 'number'
            ? hydrated.timingMs
            : typeof hydrated.timingMs?.total === 'number'
            ? hydrated.timingMs.total
            : currentScan.scanDurationMs;
        const isSwrHit =
          Boolean(hydrated.cached) ||
          hydrated.cacheStatus === 'hit' ||
          hydrated.cacheStatus === 'stale' ||
          hydrated.__cacheHeader === 'HIT' ||
          hydrated.__cacheHeader === 'STALE';
        badge.textContent = `${isSwrHit ? 'Instant' : 'Live'} · ${Math.round(safeNum(totalMs))}ms`;
        badge.classList.toggle('is-live', currentScan.mode === 'live_rpc');
      }

      currentPlan = {
        ...hydrated.plan,
        solanaDestination: hasValidDest ? rawSolDest : '',
      };
      if (cleanAddr && !cleanPreset && currentScan.mode !== 'preset') {
        writeClientHydrateSnapshot(family || activeFamily, cleanAddr, {
          scan: hydrated.scan,
          plan: hydrated.plan,
          preservation: hydrated.preservation ?? null,
          solanaBalances: hasValidDest ? hydrated.solanaBalances ?? null : null,
          solanaOverview: hasValidDest ? hydrated.solanaOverview ?? null : null,
        });
      }
      renderAll();
      if (mayOpen() && !renderedClientSwr) openApp('scanner');
      scheduleWorkspacePrewarm();

      // SWR background revalidation if server served a stale snapshot
      const isStaleSnapshot =
        !refresh && (hydrated.stale === true || hydrated.cacheStatus === 'stale' || hydrated.__cacheHeader === 'STALE');
      if (isStaleSnapshot) {
        setTimeout(() => {
          if (seq === scanSeq && !document.hidden) {
            runScan({ address: cleanAddr, presetId: cleanPreset, family, chains, refresh: true, autoOpen: false }).catch(
              () => {}
            );
          }
        }, 400);
      }
      return;
    }

    // Graceful NDJSON streaming fallback to POST /api/scan
    const payload = { address: cleanAddr, family: family || activeFamily };
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson, application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    let scan = null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('application/x-ndjson') && res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev = null;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          if (seq !== scanSeq) {
            reader.cancel().catch(() => {});
            return;
          }
          if (ev.type === 'chain' && scanBtn) {
            scanBtn.textContent = `Scanning ${ev.completed}/${ev.total}…`;
            if (badge) badge.textContent = `Scanning ${ev.completed}/${ev.total} chains…`;
          } else if (ev.type === 'done' && ev.report) {
            scan = ev.report;
          } else if (ev.type === 'error') {
            throw new Error(ev.error || 'Wallet scan failed.');
          }
        }
      }
      if (!scan) throw new Error('Scan stream ended before completing.');
    } else {
      scan = await res.json();
    }
    if (seq !== scanSeq) return;
    applyScannedReport(scan);

    if (badge) {
      badge.textContent = `Live · ${currentScan.scanDurationMs}ms`;
      badge.classList.toggle('is-live', currentScan.mode === 'live_rpc');
    }

    await Promise.all([recomputePlan(), refreshSolanaBalance()]);
    if (mayOpen()) openApp('scanner');
  } catch (err) {
    if (seq === scanSeq) {
      if (currentScan) renderAssetList();
      else renderScanPrompt();
      showToast(err.message);
    }
  } finally {
    if (seq === scanSeq) setScanBusy(false);
  }
}

function getActiveBridgePreference() {
  const select = document.getElementById('bridgePrefSelect');
  const cctpOpt = select ? Array.from(select.options).find((o) => o.value === 'cctp') : null;
  if (cctpOpt) {
    cctpOpt.disabled = outputAsset === 'SOL';
    cctpOpt.textContent = outputAsset === 'SOL' ? 'Circle CCTP (USDC only)' : 'Circle CCTP 1:1';
  }
  if (select && outputAsset === 'SOL' && select.value === 'cctp') {
    select.value = 'auto';
  }
  return select?.value || 'auto';
}

async function recomputePlan() {
  if (!currentScan) return;
  clearOneClickSweepSummary();
  const seq = ++planSeq;
  const rawSolDest = document.getElementById('solanaDestInput')?.value.trim() || '';
  const hasValidDest = Boolean(rawSolDest && isValidSolanaBase58(rawSolDest));
  const previewSolDest = hasValidDest ? rawSolDest : PREVIEW_SOLANA_PLACEHOLDER;
  const usePermit2Batch = document.getElementById('permit2Toggle').checked;
  const includeBurns = document.getElementById('burnToggle').checked;
  const bridgePreference = getActiveBridgePreference();
  const protocolFeeBps = getActiveProtocolFeeBps();
  const feeRecipientEvm = getActiveFeeRecipientEvm();
  const effectiveScan = buildEffectiveScanForPlan();

  try {
    const plan = await api('/api/plan', {
      method: 'POST',
      body: JSON.stringify({
        scan: effectiveScan,
        selectedAssetIds: Array.from(selectedAssetIds),
        solanaDestination: previewSolDest,
        usePermit2Batch,
        includeBurns,
        outputAsset,
        bridgePreference,
        protocolFeeBps,
        feeRecipientEvm,
        hasSolanaUsdcAta: solanaBalances ? Boolean(solanaBalances.hasUsdcAta) : undefined,
      }),
    });
    if (seq !== planSeq) return;
    currentPlan = {
      ...plan,
      solanaDestination: hasValidDest ? rawSolDest : '',
    };
    renderAll();
  } catch (err) {
    if (seq === planSeq) showToast(err.message);
  }
}

function renderAll() {
  if (!currentScan || !currentPlan) return;
  updateWalletButtons();

  const t = currentPlan.totals;
  const pref = currentPlan.bridgePreference || getActiveBridgePreference();
  const feePct = currentPlan.protocolFeePercent ?? (getActiveProtocolFeeBps() ?? 0) / 100;
  const stats = estimateChainCallCounts();

  // Topbar counters
  const tabLegEl = document.getElementById('tabLegCount');
  setTabCount(tabLegEl, currentPlan.legs.length);
  const tabBurnEl = document.getElementById('tabBurnCount');
  const activeJobsCount = backgroundJobs.filter((j) => j.status === 'active').length;
  if (tabBurnEl) {
    setTabCount(tabBurnEl,
      isProMode() ? activeJobsCount || currentPlan.burnManifest.length : activeJobsCount
    );
  }

  // Quiet source strip summary
  const sourceSummaryEl = document.getElementById('sourceSummaryText');
  if (sourceSummaryEl) {
    const activeChainCount = currentScan.chains.filter((c) => c.assetCount > 0).length;
    const blocked = t.honeypotsSkippedCount;
    const blockedNote = blocked > 0 ? `${blocked} ${blocked === 1 ? 'honeypot' : 'honeypots'} blocked` : '';
    sourceSummaryEl.textContent = isProMode()
      ? `$${currentScan.totals.grossUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })} across ${activeChainCount} ${activeChainCount === 1 ? 'chain' : 'chains'}${blockedNote ? ' · ' + blockedNote : ''}`
      : blockedNote;
  }

  // Right Sticky Sweep Card: Payout Hero
  const payoutLogo = document.getElementById('payoutAssetLogo');
  if (payoutLogo) payoutLogo.src = outputLogo();

  const fin = getEffectivePlanFinancials();
  const netEl = document.getElementById('kpiNetUsdc');
  if (netEl) {
    netEl.textContent =
      outputAsset === 'SOL'
        ? `${fin.effectiveNetSol.toFixed(2)} SOL`
        : `$${fin.effectiveNetUsdc.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  dispatchTurgaliumBalanceUpdated();
  const subEl = document.getElementById('kpiNetSub');
  if (subEl) {
    const estimate = outputAsset === 'SOL'
      ? `≈ $${fin.effectiveNetUsdc.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`
      : `≈ ${fin.effectiveNetSol.toFixed(2)} SOL`;
    const eta = pref === 'cctp' ? `~${t.estimatedFastestSec || 20}s Circle CCTP` : '~2–15s auto-fill';
    subEl.textContent = isProMode() ? `${estimate} · ${eta}` : outputAsset === 'SOL' ? estimate : '';
  }

  // Receipt Summary Rows & From Well
  const selTextEl = document.getElementById('summarySelectedText');
  const fromSumEl = document.getElementById('sweepFromSummary');
  {
    const assetCount = t.tokensSoldCount + t.defiWithdrawnCount;
    const chainCount = currentPlan.legs.length;
    const burnPart = isProMode() && t.tokensBurnedCount > 0 ? ` · ${t.tokensBurnedCount} burns` : '';
    const assets = `${assetCount} ${assetCount === 1 ? 'asset' : 'assets'}`;
    const summaryStr = isProMode() ? `${assets}${burnPart} (${chainCount} ${chainCount === 1 ? 'chain' : 'chains'})` : assets;
    if (selTextEl) selTextEl.textContent = summaryStr;
    if (fromSumEl) {
      const grossSelectedUsd = safeNum(t.grossUsd);
      fromSumEl.textContent = assetCount > 0 && grossSelectedUsd > 0
        ? `${fmtUsd(grossSelectedUsd)} · ${summaryStr}`
        : summaryStr;
    }
  }
  const liteCostEl = document.getElementById('summaryLiteCostText');
  if (liteCostEl) {
    const combinedFees = safeNum(t.totalGasUsd) + fin.effectiveProtocolFeeUsd;
    liteCostEl.textContent =
      currentPlan.legs.length > 0
        ? `~$${combinedFees.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : '$0.00';
  }
  const routeLogosEl = document.getElementById('summaryRouteLogos');
  if (routeLogosEl) routeLogosEl.innerHTML = getBridgeProviderLogosHtml(pref);

  const gasEl = document.getElementById('summaryGasText');
  if (gasEl) {
    const savedPart = stats.popupsSaved > 0 ? ` · saves ${stats.popupsSaved} popups` : '';
    gasEl.textContent = `~$${t.totalGasUsd.toFixed(2)}${savedPart}`;
  }

  const feeEl = document.getElementById('summaryFeeText');
  if (feeEl) {
    feeEl.textContent = '0% · Free (MIT)';
  }

  // Activity view topology SVG
  const flowMeta = document.getElementById('flowSummaryMeta');
  if (flowMeta) {
    flowMeta.textContent = `${currentPlan.legs.length} active chain(s) · ${t.selectedAssets} selected · ~$${t.totalGasUsd.toFixed(2)} est. gas`;
  }
  const svgHost = document.getElementById('convergenceSvgHost');
  if (svgHost) {
    const svgPlan = {
      ...currentPlan,
      effectiveFeeLabel: fin.useTiered ? fin.tieredInfo.feePercentLabel : `${feePct}%`,
      totals: {
        ...t,
        effectiveProtocolFeeUsd: fin.useTiered ? fin.tieredInfo.feeUsd : safeNum(t.protocolFeeUsd),
        effectiveNetSolanaUsdc: fin.effectiveNetUsdc,
        effectiveNetSolanaSol: fin.effectiveNetSol,
      },
    };
    svgHost.innerHTML = renderConvergenceSvg(svgPlan, currentScan);
  }

  renderDefiUnwindPanel();
  renderChainFilterBar();
  renderAssetList();
  renderChainQueueList();
  renderBurnView();
  renderBackgroundAgentUI();
  renderStepHooksStrip();
}

function buildFlashUnwindPrewarmKey(chain, poolAddress, protocolFamily, userAddress) {
  return [
    String(chain || '').toLowerCase(),
    String(poolAddress || '').toLowerCase(),
    String(protocolFamily || 'aave_v3').toLowerCase(),
    String(userAddress || '').toLowerCase(),
  ].join('|');
}

function scheduleWorkspacePrewarm() {
  if (prewarmTimer) {
    clearTimeout(prewarmTimer);
    prewarmTimer = null;
  }
  if (!currentScan || !currentPlan || currentScan.mode === 'preset') return;
  const connectedEvm = getConnectedEvmAddress();
  if (!connectedEvm) return;

  prewarmTimer = setTimeout(() => {
    prewarmTimer = null;
    if (!currentScan || !currentPlan || document.hidden) return;
    if (getConnectedEvmAddress()?.toLowerCase() !== connectedEvm.toLowerCase()) return;

    // 1. Pre-warm primary blocked-debt Flash Unwind plan so click -> wallet popup is <1ms
    const flashCandidate = findPrimaryFlashUnwindCandidate();
    if (flashCandidate && flashCandidate.chain && flashCandidate.poolAddress) {
      const fKey = buildFlashUnwindPrewarmKey(
        flashCandidate.chain,
        flashCandidate.poolAddress,
        flashCandidate.protocolFamily || 'aave_v3',
        connectedEvm
      );
      workspacePrewarmer
        .prewarmFlashUnwindPlan(fKey, () =>
          api('/api/defi/flash-unwind-plan', {
            method: 'POST',
            body: JSON.stringify({
              chain: flashCandidate.chain,
              poolAddress: flashCandidate.poolAddress,
              protocolFamily: flashCandidate.protocolFamily || 'aave_v3',
              userAddress: connectedEvm,
            }),
          })
        )
        .then(() => renderStepHooksStrip())
        .catch(() => {});
    }

    // 2. Pre-warm top 2 active EVM chain batches when a verified Solana destination is set
    const rawDest = document.getElementById('solanaDestInput')?.value?.trim() || '';
    if (!rawDest || !isValidSolanaBase58(rawDest)) return;
    const effectiveScan = buildEffectiveScanForPlan();
    const bridgePref = getActiveBridgePreference();
    const feeBps = getActiveProtocolFeeBps();
    const feeRec = getActiveFeeRecipientEvm();
    const hasSolSigner = Boolean(getConnectedSolanaAddress());
    const topEvmChains = (currentPlan.legs || [])
      .filter((l) => !l.family || l.family === 'evm')
      .slice(0, 2)
      .map((l) => l.chain);

    for (const ch of topEvmChains) {
      const chainAssets = (effectiveScan?.assets || []).filter(
        (a) =>
          a.chain === ch &&
          selectedAssetIds.has(a.id) &&
          a.action !== 'SKIP_HONEYPOT' &&
          a.action !== 'SKIP_UNPRICED'
      );
      if (!chainAssets.length) continue;
      const fp = buildPrequoteFingerprint({
        chain: ch,
        chainAssets,
        outputAsset,
        solanaDestination: rawDest,
        bridgePreference: bridgePref,
        protocolFeeBps: feeBps,
        feeRecipientEvm: feeRec,
        sourceAddress: connectedEvm,
      });
      workspacePrewarmer
        .prewarmChainBatch(fp, () =>
          api('/api/tx/prepare-chain-batch', {
            method: 'POST',
            body: JSON.stringify({
              chain: ch,
              assets: chainAssets,
              userAddress: connectedEvm,
              solanaDestination: rawDest,
              outputAsset,
              bridgePreference: bridgePref,
              protocolFeeBps: feeBps,
              feeRecipientEvm: feeRec,
              bundleDefiCctp: hasSolSigner || bridgePref === 'cctp',
              consolidateMultiInputDust: true,
            }),
          }).then((b) => (b ? { ...b, __prequoteFingerprint: fp } : b))
        )
        .then(() => renderStepHooksStrip())
        .catch(() => {});
    }
  }, 180);
}

async function handleEnableAutoSignSession(triggerBtn) {
  const connectedEvm = getConnectedEvmAddress();
  if (!connectedEvm) {
    openWalletModal('evm');
    return;
  }
  const solDest = requireVerifiedSolanaDestination('enable Auto-Sign session');
  if (!solDest) return;
  const activeLeg = currentPlan?.legs?.[0];
  const flashCand = findPrimaryFlashUnwindCandidate();
  const targetChain = activeLeg?.chain || flashCand?.chain || 'base';
  const fin = getEffectivePlanFinancials();
  const maxUsd = Math.min(50_000, Math.max(25, Math.ceil(safeNum(fin?.effectiveNetUsdc || 500) * 1.15)));
  const targets = [];
  if (flashCand?.poolAddress && /^0x[0-9a-fA-F]{40}$/.test(flashCand.poolAddress)) {
    targets.push(flashCand.poolAddress);
  }
  const chainMetaEntry = currentScan?.chains?.find((c) => c.chain === targetChain);
  if (chainMetaEntry?.usdcAddress && /^0x[0-9a-fA-F]{40}$/.test(chainMetaEntry.usdcAddress)) {
    targets.push(chainMetaEntry.usdcAddress);
  }
  for (const a of (currentScan?.assets || []).filter((x) => x.chain === targetChain && /^0x[0-9a-fA-F]{40}$/.test(x.address || ''))) {
    targets.push(a.address);
    if (targets.length >= 6) break;
  }
  if (!targets.length) {
    targets.push('0x000000000022D473030F116dDEE9F6B43aC78BA3');
  }

  const origLabel = triggerBtn?.textContent || 'Enable Auto-Sign (15m)';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Requesting scoped grant…';
  }
  try {
    const grantReq = await api('/api/execution/erc7715-session-grant', {
      method: 'POST',
      body: JSON.stringify({
        chain: targetChain,
        userAddress: connectedEvm,
        solanaDestination: solDest,
        maxUsd,
        expirySeconds: 900,
        allowedTargets: targets,
      }),
    });
    const session = await requestErc7715SessionGrant(grantReq);
    showToast(`Auto-Sign active for 15m (capped $${session.maxUsd}, locked to ${shortAddr(solDest)}).`, 6500);
    renderStepHooksStrip();
  } catch (err) {
    if (!isUserRejectedError(err)) {
      showToast(err?.message || 'Wallet does not support ERC-7715 Auto-Sign permissions.', 7500);
    }
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origLabel;
    }
  }
}

function renderStepHooksStrip() {
  const host = document.getElementById('stepHooksStrip');
  if (!host) return;
  if (!currentScan || !currentPlan) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }

  const caps = getWalletBatchCapabilities();
  const autoSession = getActiveAutoSignSession();
  const stats = estimateChainCallCounts();
  const warmStats = workspacePrewarmer.stats();
  const solSignAll = isSolanaSignAllSupported();
  const hasFlash = Boolean(findPrimaryFlashUnwindCandidate());
  const legs = currentPlan.legs || [];

  if (!legs.length && !hasFlash && !autoSession) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }

  const pro = isProMode();
  const prewarmReady = warmStats.warmBatches > 0 || warmStats.warmFlashPlans > 0;
  let modeBadge = pro ? 'Standard Wallet · 1-by-1' : 'Fast Sweep Ready';
  let badgeTone = '';
  let subCopy = pro
    ? 'Standard wallets confirm each transaction separately. Transactions are pre-built in the background; use a Smart Wallet for single-signature batches.'
    : 'Transactions are prepared in advance so confirmations finish quickly. Smart Wallets combine multiple steps into one approval.';

  if (autoSession?.active) {
    const minsLeft = Math.max(1, Math.ceil((autoSession.expiresAt - Date.now()) / 60_000));
    modeBadge = `Auto-Sign Active · ${minsLeft}m`;
    badgeTone = 'is-emerald';
    subCopy = pro
      ? `Scoped session locked to ${shortAddr(autoSession.lockedSolanaDestination)} (max $${safeNum(autoSession.maxUsd).toFixed(0)}) — steps run without extra wallet popups.`
      : `Session locked to ${shortAddr(autoSession.lockedSolanaDestination)} (max $${safeNum(autoSession.maxUsd).toFixed(0)}) — steps finish without extra popups.`;
  } else if (caps?.anyPermissions) {
    modeBadge = 'Auto-Sign Ready';
    badgeTone = 'is-emerald';
    subCopy =
      'Grant one 15-minute spending session so all sweep steps finish automatically without repeated wallet popups.';
  } else if (caps?.anySupported) {
    const sigTarget = Math.max(1, legs.length || 1);
    const totalCalls = Math.max(sigTarget, stats.totalCalls || (hasFlash ? 3 : sigTarget));
    modeBadge = `1-Click Batch (${totalCalls} steps → ${sigTarget} ${sigTarget === 1 ? 'sign' : 'signs'})`;
    badgeTone = 'is-sky';
    subCopy =
      'Combines approvals, withdrawals, and bridges into a single wallet confirmation per chain.';
  } else if (solSignAll && !getConnectedEvmAddress()) {
    modeBadge = '1-Sign Solana Batch Ready';
    badgeTone = 'is-sky';
    subCopy =
      'Multi-step Solana actions sign together in a single wallet prompt and complete automatically.';
  }

  const chips = [
    {
      label: prewarmReady ? '1. Routes Ready' : '1. Prepare Routes',
      cls: prewarmReady ? 'is-done' : '',
    },
    {
      label: autoSession?.active
        ? '2. Auto-Sign Active'
        : caps?.anySupported
        ? '2. Single Batch Approval'
        : hasFlash
        ? '2. Flash Unwind'
        : '2. Guided Steps',
      cls: activeStepHookStatus?.activeStep === 'sign' ? 'is-active' : '',
    },
    {
      label: '3. Arrive on Solana',
      cls: activeStepHookStatus?.activeStep === 'confirm' ? 'is-active' : '',
    },
  ];

  const actionBtnHtml = autoSession?.active
    ? '<button type="button" class="step-hooks-btn is-ghost" id="revokeAutoSignBtn">Turn Off Auto-Sign</button>'
    : caps?.anyPermissions
    ? '<button type="button" class="step-hooks-btn" id="enableAutoSignBtn">Enable Auto-Sign (15m)</button>'
    : '';

  host.classList.remove('hidden');
  host.classList.toggle('is-autosign', Boolean(autoSession?.active));
  host.classList.toggle('in-progress', Boolean(activeStepHookStatus?.activeStep));
  host.innerHTML = `
    <div class="step-hooks-head">
      <span class="step-hooks-title"><span class="step-hooks-dot${badgeTone === 'is-emerald' ? ' is-emerald' : ''}"></span><span>Execution Flow</span></span>
      <span class="step-hooks-badge ${badgeTone}">${escapeHtml(modeBadge)}</span>
    </div>
    <p class="step-hooks-sub">${escapeHtml(activeStepHookStatus?.detail || subCopy)}</p>
    <div class="step-hooks-rail">
      ${chips.map((c) => `<span class="step-hook-chip ${c.cls}">${escapeHtml(c.label)}</span>`).join('')}
    </div>
    ${actionBtnHtml ? `<div class="step-hooks-actions">${actionBtnHtml}</div>` : ''}
  `;

  document.getElementById('enableAutoSignBtn')?.addEventListener('click', (ev) => {
    handleEnableAutoSignSession(ev.currentTarget);
  });
  document.getElementById('revokeAutoSignBtn')?.addEventListener('click', () => {
    revokeAutoSignSession();
    showToast('Auto-Sign session revoked.');
    renderStepHooksStrip();
  });
}

function renderChainFilterBar() {
  const host = document.getElementById('chainFilterBar');
  if (!host || !currentScan) return;

  const chips = [
    `<button type="button" class="chain-chip ${activeChainFilter === 'all' ? 'active' : ''}" data-chain-filter="all">
      <span>All Chains</span>
      <span class="chain-chip-val">${escapeHtml(fmtUsd(currentPlan.totals.netSolanaUsdc))}</span>
    </button>`,
  ];

  const visibleChains = currentScan.chains
    .filter((c) => c.assetCount > 0)
    .map((c) => {
      const leg = currentPlan.legs.find((l) => l.chain === c.chain);
      const val = leg && leg.bridgedUsdc > 0 ? leg.bridgedUsdc : Number(c.grossUsd || 0);
      return { c, val, hasLeg: Boolean(leg && leg.bridgedUsdc > 0) };
    })
    .sort((a, b) => Number(b.val || 0) - Number(a.val || 0));

  const chainPicker = document.getElementById('scanChain');
  chainPicker.replaceChildren(new Option('All chains', 'all'), ...visibleChains.map(({ c }) => new Option(c.chainName, c.chain)));
  chainPicker.value = activeChainFilter;
  if (!isProMode()) {
    host.replaceChildren();
    return;
  }

  for (const { c, val } of visibleChains) {
    const logoPath = getChainLogoPath(c.chain);
    const darkCls = needsDarkLogoBacking(c.chain) ? ' logo-dark-backing' : '';
    chips.push(`
      <button type="button" class="chain-chip ${activeChainFilter === c.chain ? 'active' : ''}" data-chain-filter="${escapeHtml(c.chain)}">
        <img src="${escapeHtml(logoPath)}" alt="" class="chain-logo-xs${darkCls}" />
        <span>${escapeHtml(c.chainName)}</span>
        <span class="chain-chip-val">${escapeHtml(fmtUsd(val))}</span>
      </button>
    `);
  }

  host.innerHTML = chips.join('');
  host.querySelectorAll('[data-chain-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeChainFilter = btn.dataset.chainFilter || 'all';
      renderChainFilterBar();
      renderAssetList();
    });
  });
}

function formatRoiTooltip(a) {
  const bd = a.roiCostBreakdown;
  if (!bd) return a.actionReason || '';
  const parts = [
    `Gas $${(bd.gasUsd || 0).toFixed(2)}`,
    bd.l1DataFeeUsd > 0 ? `L1 data $${bd.l1DataFeeUsd.toFixed(3)}` : null,
    `Slippage $${(bd.slippageUsd || 0).toFixed(2)}`,
    bd.bridgeFeeUsd > 0 ? `Bridge $${bd.bridgeFeeUsd.toFixed(2)}` : null,
    bd.solanaAtaRentUsd > 0 ? `Solana ATA rent $${bd.solanaAtaRentUsd.toFixed(2)}` : null,
    `Turgalium fee $${(bd.protocolFeeUsd || 0).toFixed(2)}`,
  ].filter(Boolean);
  return `${parts.join(' + ')} = $${(bd.totalCostUsd || 0).toFixed(2)} total cost`;
}

function renderRoiVerdictBadge(a) {
  if (a.action === 'SKIP_HONEYPOT') return `<span class="action-tag tag-skip">Honeypot</span>`;
  if (a.action === 'SKIP_UNPRICED') return `<span class="action-tag tag-skip" title="${escapeHtml(a.actionReason || 'Price or liquidity lookup unavailable')}">Unpriced</span>`;
  if (a.action === 'BURN_ZERO_LIQUIDITY') return `<span class="action-tag tag-burn">Burn $0</span>`;
  if (isDefiAsset(a) && a.defiExitPlan?.preflightStatus === 'blocked') {
    const tip = escapeHtml(a.defiExitPlan?.preflightReason || a.actionReason || '');
    if (a.defiExitPlan.exitStrategy === 'cooldown_blocked' || a.defiExitPlan.cooldownDetected) {
      return `<span class="roi-pill roi-low" title="${tip}">Locked</span>`;
    }
    if ((a.defiDebtUsd || a.defiExitPlan.debtUsd || 0) > 0) {
      return `<span class="roi-pill roi-low" title="${tip}">Debt Guard</span>`;
    }
    if (a.defiExitPlan.exitStrategy === 'external_app_exit') {
      return `<span class="action-tag tag-defi" title="${tip}">Protocol App</span>`;
    }
  }
  const v = a.roiVerdict;
  const pct = typeof a.effectiveCostPct === 'number' ? a.effectiveCostPct.toFixed(0) : null;
  const net = typeof a.netRoiUsd === 'number' ? a.netRoiUsd : null;
  const tip = escapeHtml(formatRoiTooltip(a));
  if (v === 'worth_it') {
    if (!isProMode()) return '';
    return `<span class="roi-pill roi-worth" title="${tip}">Worth It</span>`;
  }
  if (v === 'low_efficiency') {
    if (typeof a.effectiveCostPct === 'number' && a.effectiveCostPct < 15) {
      return `<span class="roi-pill roi-low" title="${tip}">Small Balance</span>`;
    }
    return `<span class="roi-pill roi-low" title="${tip}">High Cost (${pct ?? '—'}% fees)</span>`;
  }
  if (v === 'negative_roi' || a.action === 'SKIP_GAS_NEGATIVE' || a.action === 'SKIP_NEGATIVE_ROI') {
    if (net !== null && net > 0) {
      const posStr = `$${net.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      return `<span class="roi-pill roi-low" title="${tip}">Unroutable (Est. ${posStr})</span>`;
    }
    const negAbs = net !== null ? Math.abs(net) : 0;
    const signedStr = `-$${negAbs.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return `<span class="roi-pill roi-neg" title="${tip}">Negative ROI (${signedStr})</span>`;
  }
  return compactActionTag(a.action);
}

function compactActionTag(action) {
  if (action === 'WITHDRAW_AND_BRIDGE') return `<span class="action-tag tag-defi">1-Click Exit</span>`;
  if (action === 'BRIDGE_DIRECT_USDC') return `<span class="action-tag tag-direct">USDC</span>`;
  if (action === 'SELL_AND_BRIDGE') return `<span class="action-tag tag-sell">Swap</span>`;
  if (action === 'BURN_ZERO_LIQUIDITY') return `<span class="action-tag tag-burn">Burn</span>`;
  if (action === 'SKIP_HONEYPOT') return `<span class="action-tag tag-skip">Honeypot</span>`;
  if (action === 'SKIP_UNPRICED') return `<span class="action-tag tag-skip">Unpriced</span>`;
  return `<span class="action-tag tag-skip">Dust</span>`;
}

// =====================================================================
// DEDICATED DEFI QUICK-UNWIND PANEL & AUTOMATIC GUIDED STEPPER
// =====================================================================

function isDefiAsset(a) {
  return Boolean(a && (a.kind === 'defi_position' || a.action === 'WITHDRAW_AND_BRIDGE' || a.defiExitPlan));
}

function sanitizePlainDefiText(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/\bWITHDRAW_AND_BRIDGE\b/g, 'protocol withdrawal')
    .replace(/\bSELL_AND_BRIDGE\b/g, 'instant swap')
    .replace(/\bBRIDGE_DIRECT_USDC\b/g, 'direct bridge')
    .replace(/\bComet\.withdraw\([^)]*\)/gi, 'Compound withdrawal')
    .replace(/\bPool\.withdraw\([^)]*\)/gi, 'Aave withdrawal')
    .replace(/\bERC4626\.redeem\([^)]*\)/gi, 'Vault withdrawal')
    .replace(/\b0x[0-9a-fA-F]{8,}\b/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function getProtocolGroupName(asset) {
  const raw = String(
    asset?.defiExitPlan?.protocolName || asset?.defiExitPlan?.protocol || asset?.protocol || ''
  ).trim();
  const low = raw.toLowerCase();
  if (low.includes('aave')) return 'Aave v3';
  if (low.includes('compound')) return 'Compound v3';
  if (low.includes('morpho')) return 'Morpho / Vaults';
  if (low.includes('lido')) return 'Lido';
  if (low.includes('uniswap')) return 'Uniswap LP';
  if (low.includes('curve')) return 'Curve';
  if (low.includes('spark')) return 'Spark Vaults';
  if (low.includes('sky')) return 'Sky Vaults';
  if (low.includes('ethena')) return 'Ethena Vaults';
  if (low.includes('erc-4626') || low.includes('erc4626') || low === 'vault') return 'Morpho / Vaults';
  if (low.includes('cosmos')) return 'Cosmos Staking';
  if (low.includes('sui')) return 'Sui Staking';
  return raw || 'DeFi Vaults';
}

function getPlainDisplayToken(asset, plan) {
  const sym = String(asset?.symbol || '').trim();
  const underlying = String(plan?.underlyingSymbol || asset?.underlyingSymbol || '').trim();
  if (!underlying) return sym || 'Token';
  const lowSym = sym.toLowerCase();
  const isReceiptToken =
    lowSym.startsWith('aeth') ||
    lowSym.startsWith('aarb') ||
    lowSym.startsWith('apol') ||
    lowSym.startsWith('abas') ||
    lowSym.startsWith('aopt') ||
    lowSym.startsWith('aava') ||
    lowSym.startsWith('cusdc') ||
    lowSym.startsWith('cweth') ||
    lowSym.startsWith('sdai') ||
    lowSym.startsWith('susds') ||
    lowSym.startsWith('susde') ||
    lowSym.startsWith('gt') ||
    lowSym.startsWith('mw') ||
    lowSym.startsWith('yv') ||
    lowSym.includes('vault');
  if (isReceiptToken) return underlying;
  return sym || underlying;
}

function normalizeDefiPosition(asset, targetOut = outputAsset) {
  const plan = asset?.defiExitPlan && typeof asset.defiExitPlan === 'object' ? asset.defiExitPlan : null;
  const backendDisplay =
    asset?.defiDisplay && typeof asset.defiDisplay === 'object' ? asset.defiDisplay : null;
  const protocolGroup =
    plan?.protocolName || plan?.protocol
      ? getProtocolGroupName(asset)
      : backendDisplay?.protocolGroup || getProtocolGroupName(asset);
  const localLogo = getProtocolLogoPath(protocolGroup) || getProtocolLogoPath(asset?.protocol) || '/logos/vault.svg';
  const remoteLogo = safeHttpUrl(asset?.protocolLogoUrl || plan?.protocolLogoUrl);
  const protocolLogo = localLogo === '/logos/vault.svg' && remoteLogo ? remoteLogo : localLogo;
  const protocolUrl = safeHttpUrl(asset?.protocolUrl || plan?.protocolUrl);
  const chainLogo = getChainLogoPath(asset?.chain);
  const modeRaw = String(
    plan?.exitStrategy || plan?.routeKind || plan?.mode || plan?.exitMode || plan?.strategy || ''
  ).toLowerCase();
  const statusRaw = String(plan?.preflightStatus || plan?.status || plan?.healthStatus || '').toLowerCase();
  const protoLow = protocolGroup.toLowerCase();

  const debtUsd = Number(asset?.aaveDebtUsd || asset?.defiDebtUsd || plan?.debtUsd || 0);
  const netUsd =
    typeof asset?.defiNetUsd === 'number'
      ? asset.defiNetUsd
      : typeof plan?.netUsd === 'number'
      ? plan.netUsd
      : null;
  const healthFactor =
    typeof asset?.aaveHealthFactor === 'number'
      ? asset.aaveHealthFactor
      : typeof asset?.defiHealthFactor === 'number'
      ? asset.defiHealthFactor
      : typeof plan?.projectedHealthFactor === 'number'
      ? plan.projectedHealthFactor
      : null;
  const unlockAt = Number(asset?.defiUnlockAt || plan?.unlockAt || 0);
  const isExternalApp = Boolean(
    plan?.protocolId === 'external_protocol' ||
      plan?.exitStrategy === 'external_app_exit' ||
      plan?.routeKind === 'external_app'
  );

  const hasDebt = Boolean(
    plan?.debtGuardActive ||
      modeRaw.includes('debt') ||
      modeRaw.includes('partial') ||
      debtUsd > 0
  );
  const explicitSwapStrategy = Boolean(
    modeRaw.includes('direct_swap') ||
      modeRaw.includes('instant_dex_swap') ||
      modeRaw.includes('swap') ||
      asset?.stakedExitMode === 'instant_liquid_stake'
  );
  const hasTrueCooldown = Boolean(
    !explicitSwapStrategy &&
      (plan?.cooldownDetected ||
        modeRaw.includes('unbonding') ||
        modeRaw.includes('unstake') ||
        statusRaw === 'cooldown' ||
        statusRaw === 'locked' ||
        unlockAt > Math.floor(Date.now() / 1000) ||
        asset?.stakedExitMode === 'native_unstake' ||
        asset?.stakedExitMode === 'scheduled_authz_autosweep')
  );
  const hasCooldown = Boolean(
    hasTrueCooldown ||
      (!explicitSwapStrategy && !hasDebt && (modeRaw.includes('cooldown') || modeRaw.includes('lock')))
  );
  const isInstantSwap = Boolean(
    explicitSwapStrategy || (!hasCooldown && protoLow.includes('lido'))
  );

  let category = 'one_click';
  if (hasDebt && !hasTrueCooldown) category = 'debt_guard';
  else if (hasCooldown) category = 'cooldown';
  else if (hasDebt) category = 'debt_guard';
  else if (isInstantSwap) category = 'instant_swap';
  else if (isExternalApp) category = 'external_app';

  const defaultBadges = {
    one_click: { icon: 'zap', text: '1-Click Extract → Solana' },
    instant_swap: { icon: 'refresh-cw', text: 'Instant Swap (Skips Cooldown)' },
    debt_guard: isExternalApp
      ? { icon: 'shield-alert', text: 'Active Borrow · Protocol App' }
      : statusRaw === 'blocked'
      ? { icon: 'zap', text: 'Active Debt · Flash Unwind' }
      : { icon: 'shield-check', text: 'Safe Partial (Debt Guard)' },
    cooldown: { icon: 'clock', text: 'Cooldown / Locked' },
    external_app: { icon: 'external-link', text: 'Protocol App Position' },
  };
  let badgeIcon = defaultBadges[category]?.icon || 'zap';
  const badgeText =
    plan?.badgeLabel || plan?.humanBadge
      ? sanitizePlainDefiText(plan.badgeLabel || plan.humanBadge)
      : defaultBadges[category].text;

  const underlyingSym = String(plan?.underlyingSymbol || asset?.underlyingSymbol || asset?.symbol || 'USDC');
  const displayToken = getPlainDisplayToken(asset, plan);
  const withdrawableUi =
    typeof plan?.withdrawableUi === 'number'
      ? plan.withdrawableUi
      : typeof plan?.maxSafeWithdrawUi === 'number'
      ? plan.maxSafeWithdrawUi
      : typeof plan?.expectedUnderlyingUi === 'number' && plan.expectedUnderlyingUi > 0
      ? plan.expectedUnderlyingUi
      : Number(asset?.uiBalance || 0);
  const amountFmt = formatCompactBalance(withdrawableUi);

  const isNonUsdcContractExit =
    category === 'one_click' &&
    !isInstantSwap &&
    underlyingSym.toUpperCase() !== 'USDC' &&
    asset?.family !== 'cosmos' &&
    asset?.family !== 'sui';
  const requiresTwoStep = Boolean(
    plan?.requiresSecondStep || plan?.twoStep || plan?.requiresFollowUpBridge || isNonUsdcContractExit
  );
  const sigCount =
    typeof plan?.signaturesRequired === 'number'
      ? plan.signaturesRequired
      : typeof plan?.signatureCount === 'number'
      ? plan.signatureCount
      : requiresTwoStep || category === 'cooldown'
      ? 2
      : 1;
  const sigLabel = sigCount <= 1 ? '1 signature' : `${sigCount} guided steps`;

  // Pre-flight status pill & plain-English warning reason
  let preflightLevel = 'verified'; // 'verified' | 'warn' | 'blocked'
  let preflightIcon = 'check';
  let preflightLabel = 'Verified withdrawable';
  let warningReason = '';

  const isZeroValueDefi =
    Number(asset?.grossUsd || 0) <= 0 || asset?.action === 'BURN_ZERO_LIQUIDITY';
  const explicitlyBlocked = Boolean(
    plan?.blocked ||
      statusRaw === 'blocked' ||
      statusRaw === 'reverted' ||
      statusRaw === 'failed' ||
      asset?.action === 'SKIP_HONEYPOT' ||
      asset?.action === 'SKIP_UNPRICED'
  );
  const safePartialReady = Boolean(
    plan?.safePartialSupported ||
      plan?.exitStrategy === 'safe_partial_debt_exit' ||
      (typeof plan?.maxSafeWithdrawUi === 'number' && plan.maxSafeWithdrawUi > 0) ||
      (typeof plan?.safeMaxWithdrawUsd === 'number' && plan.safeMaxWithdrawUsd > 0)
  );
  const planReason = sanitizePlainDefiText(
    plan?.blockReason || plan?.preflightReason || plan?.preflightMessage || plan?.warning || plan?.reason
  );

  if (explicitlyBlocked && hasCooldown) {
    preflightLevel = 'blocked';
    preflightIcon = 'lock';
    const unlockStr =
      unlockAt > 0
        ? new Date(unlockAt * 1000).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            timeZone: 'UTC',
          })
        : '';
    preflightLabel = unlockStr ? `Locked until ${unlockStr}` : 'Locked';
    warningReason =
      planReason || 'This position is currently locked and must unlock before it can be withdrawn.';
  } else if (explicitlyBlocked && hasDebt) {
    preflightLevel = 'blocked';
    preflightIcon = 'shield-alert';
    preflightLabel =
      healthFactor !== null
        ? `Debt guard · HF ${healthFactor.toFixed(2)}`
        : 'Debt guard active';
    warningReason =
      planReason ||
      `Active borrow of $${debtUsd.toFixed(2)}. Repay debt or manage directly on ${protocolGroup}.`;
  } else if (explicitlyBlocked && isExternalApp) {
    preflightLevel = 'blocked';
    preflightIcon = 'external-link';
    preflightLabel = `Manage on ${protocolGroup}`;
    warningReason =
      planReason ||
      `Withdraw on ${protocolGroup}, then sweep unlocked ${displayToken} to Solana.`;
  } else if (explicitlyBlocked) {
    preflightLevel = 'blocked';
    preflightIcon = 'x-circle';
    preflightLabel = 'Cannot withdraw';
    warningReason = planReason || 'Pre-flight check detected a restriction on this position.';
  } else if (hasCooldown) {
    preflightLevel = 'warn';
    preflightIcon = 'clock';
    preflightLabel = 'Cooldown required';
    warningReason =
      planReason ||
      sanitizePlainDefiText(plan?.cooldownLabel) ||
      'This protocol requires an unbonding cooldown period before tokens can be bridged to Solana.';
  } else if (hasDebt) {
    preflightLevel = safePartialReady ? 'warn' : 'blocked';
    preflightIcon = safePartialReady ? 'shield-check' : 'shield-alert';
    preflightLabel = safePartialReady ? 'Safe partial ready' : 'Debt guard active';
    const debtStr = debtUsd > 0 ? `$${debtUsd.toFixed(2)}` : 'active';
    const hfStr = healthFactor !== null ? ` (health factor ${healthFactor.toFixed(2)})` : '';
    warningReason =
      planReason ||
      (safePartialReady
        ? `Active borrow of ${debtStr}${hfStr}. Turgalium withdraws only the safe excess collateral.`
        : `Active borrow of ${debtStr}${hfStr}. Repay borrow before full withdrawal to protect your position.`);
  } else if (isZeroValueDefi) {
    preflightLevel = 'blocked';
    preflightIcon = 'ban';
    preflightLabel = 'Zero Liquidity · Unextractable';
    warningReason = 'No verified withdrawable liquidity ($0.00). Position cannot be extracted to Solana.';
  } else if (asset?.roiVerdict === 'negative_roi') {
    preflightLevel = 'blocked';
    preflightIcon = 'ban';
    preflightLabel = 'Fees exceed value';
    const cleanedReason = sanitizePlainDefiText(plan?.preflightMessage || asset?.actionReason);
    warningReason =
      cleanedReason && !/opt-in burn|0x\.\.\.dead/i.test(cleanedReason)
        ? cleanedReason
        : 'Estimated network and bridge costs exceed the withdrawable value.';
  } else if (asset?.roiVerdict === 'low_efficiency') {
    preflightLevel = 'warn';
    preflightIcon = 'alert-triangle';
    if (typeof asset?.effectiveCostPct === 'number' && asset.effectiveCostPct < 15) {
      preflightLabel = 'Small balance';
      const valUsd = safeNum(asset?.grossUsd).toFixed(2);
      warningReason = `Verified withdrawable ($${valUsd}). Small balance — best swept together with other assets on this chain.`;
    } else {
      preflightLabel = 'High network cost';
      const pct = typeof asset?.effectiveCostPct === 'number' ? `${asset.effectiveCostPct.toFixed(0)}%` : 'elevated';
      warningReason = `Verified withdrawable, though total fees are ${pct} of position value.`;
    }
  } else if (statusRaw === 'warn' || statusRaw === 'warning' || statusRaw === 'caution') {
    preflightLevel = 'warn';
    preflightIcon = 'alert-triangle';
    preflightLabel = sanitizePlainDefiText(plan?.preflightLabel) || 'Review before exit';
    warningReason = planReason || '';
  }

  let finalBadgeText = badgeText;
  if (preflightLevel === 'blocked' && (category === 'one_click' || category === 'instant_swap')) {
    category = 'blocked';
    badgeIcon = 'ban';
    finalBadgeText = isZeroValueDefi
      ? 'Zero Liquidity · Unextractable'
      : asset?.roiVerdict === 'negative_roi'
      ? 'Unextractable · Fees Exceed Value'
      : 'Blocked · Cannot Extract';
  }

  const posType = asset?.defiPositionType || plan?.positionType || '';
  const customRoute = plan?.routeLine || plan?.routeSummary || plan?.plainRoute;
  let routeLine;
  if (customRoute && category !== 'blocked') {
    routeLine = sanitizePlainDefiText(customRoute);
  } else if (isExternalApp && hasDebt) {
    const netPart = netUsd !== null ? ` · Net $${netUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : '';
    const hfPart = healthFactor !== null ? ` · HF ${healthFactor.toFixed(2)}` : '';
    routeLine = `${protocolGroup} (${asset?.chainName || asset?.chain}) · ${amountFmt} ${displayToken} supplied${netPart}${hfPart}`;
  } else if (isExternalApp || category === 'blocked') {
    routeLine = `${protocolGroup} (${asset?.chainName || asset?.chain}) · ${amountFmt} ${displayToken}${posType ? ` · ${posType}` : ''}`;
  } else {
    routeLine = `${protocolGroup} (${asset?.chainName || asset?.chain}) · ${amountFmt} ${displayToken} → Solana ${targetOut} · ${sigLabel}`;
  }

  const isReady =
    !isExternalApp &&
    category !== 'blocked' &&
    (preflightLevel === 'verified' ||
      (preflightLevel === 'warn' && !hasCooldown && (!hasDebt || safePartialReady)));

  const contractAddress =
    plan?.contractAddress || plan?.targetContract || plan?.poolAddress || asset?.protocolAddress || asset?.address || '—';
  const calldataPreview = plan?.calldataPreview || plan?.calldata || asset?.calldataPreview || '';
  const methodLabel = plan?.methodName || plan?.methodSignature || '';

  return {
    asset,
    protocolGroup,
    protocolLogo,
    protocolUrl,
    chainLogo,
    category,
    badgeIcon,
    badgeText: finalBadgeText,
    routeLine,
    preflightLevel,
    preflightIcon,
    preflightLabel,
    warningReason,
    isReady,
    isExternalApp,
    debtUsd,
    netUsd,
    requiresTwoStep,
    sigCount,
    underlyingSym,
    displayToken,
    contractAddress,
    calldataPreview,
    methodLabel,
  };
}

function renderDefiGuidedStepper() {
  const host = document.getElementById('defiGuidedStepper');
  if (!host) return;
  if (!defiStepperState) {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }

  host.classList.remove('hidden');
  const st = defiStepperState;
  const stepsHtml = st.steps
    .map((step, idx) => {
      const dotHtml =
        step.status === 'done'
          ? uiIcon('check', 11)
          : step.status === 'failed'
          ? uiIcon('alert-triangle', 11)
          : step.status === 'active'
          ? uiIcon('activity-dot', 11)
          : escHtml(String(idx + 1));
      const safeTxUrl = safeHttpUrl(step.txUrl);
      const txHtml = safeTxUrl
        ? ` <a class="explorer-link" href="${escHtml(safeTxUrl)}" target="_blank" rel="noopener noreferrer">${escHtml(step.txLabel || 'View tx')}</a>`
        : '';
      return `
        <div class="defi-step is-${escHtml(step.status)}" data-stepper-step="${escHtml(step.id)}">
          <div class="defi-step-top">
            <span class="defi-step-dot">${dotHtml}</span>
            <strong class="defi-step-title">${escHtml(step.title)}</strong>
          </div>
          <div class="defi-step-detail">${escHtml(step.detail || '')}${txHtml}</div>
        </div>
      `;
    })
    .join('');

  host.innerHTML = `
    <div class="defi-stepper-head">
      <div class="inline-logo-row">
        <span class="agent-pulse-dot ${st.active ? '' : 'is-idle'}"></span>
        <strong>${escHtml(st.title)}</strong>
        <span class="muted-xs pro-only">${escHtml(st.mode === 'two_stage' ? 'Guided 2-Stage Auto-Bridge' : '1-Click Atomic Extract')}</span>
      </div>
      ${
        st.dismissible
          ? `<button type="button" class="text-action muted" id="dismissDefiStepperBtn">Dismiss</button>`
          : `<span class="muted-xs">Auto-continuing…</span>`
      }
    </div>
    <div class="defi-stepper-rail">${stepsHtml}</div>
  `;

  document.getElementById('dismissDefiStepperBtn')?.addEventListener('click', () => {
    defiStepperState = null;
    renderDefiGuidedStepper();
    renderDefiUnwindPanel();
  });
}

function initDefiStepper({ title, mode = 'atomic', jobId = null }) {
  defiStepperState = {
    active: true,
    dismissible: false,
    jobId,
    title,
    mode,
    steps: [
      {
        id: 'withdraw',
        title: 'Step 1: Withdraw from Protocol',
        status: 'active',
        detail: 'Preparing protocol withdrawal…',
      },
      {
        id: 'bridge',
        title: 'Step 2: Bridge Unlocked Asset to Solana',
        status: 'pending',
        detail: mode === 'two_stage' ? 'Starts automatically once Step 1 confirms' : `Bundled into Solana ${outputAsset} route`,
      },
      {
        id: 'confirm',
        title: 'Step 3: Confirmed on Solana',
        status: 'pending',
        detail: `Waiting for ${outputAsset} arrival on Solana`,
      },
    ],
  };
  renderDefiGuidedStepper();
}

function updateDefiStepperStep(stepId, patch, metaPatch = {}) {
  if (!defiStepperState) return;
  const target = defiStepperState.steps.find((s) => s.id === stepId);
  if (target) Object.assign(target, patch);
  Object.assign(defiStepperState, metaPatch);
  renderDefiGuidedStepper();
}

function renderDefiUnwindPanel() {
  const panel = document.getElementById('defiUnwindPanel');
  const groupsHost = document.getElementById('defiProtocolGroups');
  const countBadge = document.getElementById('defiCountBadge');
  const subEl = document.getElementById('defiUnwindSub');
  const extractAllBtn = document.getElementById('extractAllDefiBtn');
  if (!panel || !groupsHost || !currentScan) return;

  const details = document.getElementById('defiDetailsBtn');
  const defiRaw = currentScan.assets.filter(isDefiAsset);
  if (!defiRaw.length && !defiStepperState) {
    details.hidden = true;
    panel.classList.add('hidden');
    groupsHost.innerHTML = '';
    return;
  }

  panel.classList.remove('hidden');
  renderDefiGuidedStepper();

  const normalized = defiRaw.map((a) => normalizeDefiPosition(a, outputAsset));
  // All positions are in the asset list. Keep the extra grouped view in
  // sight for anything that is blocked, unverified, or requires review.
  details.hidden = !normalized.length || normalized.some((n) => !n.isReady || n.preflightLevel !== 'verified');
  const readyPositions = normalized.filter((n) => n.isReady);
  const totalDefiUsd = normalized.reduce((s, n) => s + Number(n.asset.grossUsd || 0), 0);
  const readyUsd = readyPositions.reduce((s, n) => s + Number(n.asset.grossUsd || 0), 0);
  const uniqueChains = new Set(normalized.map((n) => n.asset.chain)).size;

  if (countBadge) countBadge.textContent = String(normalized.length);
  if (subEl) {
    const readyPart =
      readyPositions.length === normalized.length
        ? `${readyPositions.length} ready ${readyPositions.length === 1 ? 'position' : 'positions'}`
        : `${readyPositions.length} of ${normalized.length} ready`;
    subEl.textContent = `${readyPart} · $${totalDefiUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })} across ${uniqueChains} ${uniqueChains === 1 ? 'chain' : 'chains'} → Solana ${outputAsset}`;
  }

  if (extractAllBtn) {
    extractAllBtn.disabled = readyPositions.length === 0;
    extractAllBtn.textContent =
      readyPositions.length > 0
        ? `Extract Ready DeFi (${fmtUsd(readyUsd)})`
        : 'No Ready DeFi Positions';
  }

  // Group by normalized protocol name; sort Ready positions & Ready groups FIRST
  const groupMap = new Map();
  for (const pos of normalized) {
    const key = pos.protocolGroup;
    if (!groupMap.has(key)) {
      groupMap.set(key, {
        name: key,
        logo: pos.protocolLogo,
        protocolUrl: pos.protocolUrl || '',
        positions: [],
        totalUsd: 0,
        readyUsd: 0,
        readyCount: 0,
      });
    }
    const grp = groupMap.get(key);
    grp.positions.push(pos);
    grp.totalUsd += Number(pos.asset.grossUsd || 0);
    if (!grp.protocolUrl && pos.protocolUrl) grp.protocolUrl = pos.protocolUrl;
    if (pos.isReady) {
      grp.readyCount += 1;
      grp.readyUsd += Number(pos.asset.grossUsd || 0);
    }
  }
  const allGroups = Array.from(groupMap.values()).map((grp) => {
    grp.positions.sort((a, b) => {
      if (a.isReady !== b.isReady) return a.isReady ? -1 : 1;
      return Number(b.asset.grossUsd || 0) - Number(a.asset.grossUsd || 0);
    });
    return grp;
  });
  const hasFlashUnwindCandidate = (grp) =>
    grp.positions.some(
      (p) =>
        p.category === 'debt_guard' &&
        !p.isReady &&
        /aave|neverland|hyperlend|hypurrfi|spark|seamless|lendle|zerolend|kinza|radiant|tydro|compound|venus|benqi|moonwell|mendi|morpho/i.test(
          String(p.asset?.protocol || grp.name || '')
        )
    );
  const readyGroups = allGroups
    .filter((g) => g.readyCount > 0 || hasFlashUnwindCandidate(g))
    .sort((a, b) => {
      if ((a.readyCount > 0) !== (b.readyCount > 0)) return a.readyCount > 0 ? -1 : 1;
      return b.readyUsd - a.readyUsd || b.totalUsd - a.totalUsd;
    });
  const unavailableGroups = allGroups
    .filter((g) => g.readyCount === 0 && !hasFlashUnwindCandidate(g))
    .sort((a, b) => b.totalUsd - a.totalUsd);
  const unavailablePositionsCount = unavailableGroups.reduce((s, g) => s + g.positions.length, 0);

  const renderGroupCard = (grp) => {
    const posRowsHtml = grp.positions
      .map((pos) => {
        const a = pos.asset;
        const checked = selectedAssetIds.has(a.id);
        const badgeClass =
          pos.category === 'one_click'
            ? 'defi-badge-oneclick'
            : pos.category === 'instant_swap' || pos.category === 'external_app'
            ? 'defi-badge-swap'
            : pos.category === 'debt_guard'
            ? 'defi-badge-guard'
            : pos.category === 'blocked'
            ? 'defi-badge-blocked'
            : 'defi-badge-cooldown';
        const statusClass =
          pos.preflightLevel === 'verified'
            ? 'defi-status-verified'
            : pos.preflightLevel === 'warn'
            ? 'defi-status-warn'
            : 'defi-status-blocked';
        const usdStr = `$${Number(a.grossUsd || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
        const netSubStr =
          pos.debtUsd > 0 && pos.netUsd !== null
            ? `Net $${pos.netUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}`
            : a.chainName;

        const techDetailsRows = [
          `<div class="defi-tech-kv"><span>Protocol contract</span><code class="mono">${escHtml(pos.contractAddress)}</code></div>`,
          `<div class="defi-tech-kv"><span>Position token</span><code class="mono">${escHtml(a.symbol)} (${escHtml(a.address)})</code></div>`,
          `<div class="defi-tech-kv"><span>Raw balance</span><code class="mono">${escHtml(String(a.rawBalance || '0'))} (${escHtml(String(a.decimals ?? 18))} dec)</code></div>`,
          pos.methodLabel
            ? `<div class="defi-tech-kv"><span>Method</span><code class="mono">${escHtml(pos.methodLabel)}</code></div>`
            : '',
          pos.calldataPreview
            ? `<div class="defi-tech-kv"><span>Calldata preview</span><code class="mono">${escHtml(pos.calldataPreview)}</code></div>`
            : '',
        ]
          .filter(Boolean)
          .join('');

        return `
          <div class="defi-pos-row ${checked ? 'is-checked' : ''} ${pos.isReady ? '' : 'is-restricted'}" data-defi-asset-id="${escHtml(a.id)}">
            <div class="defi-pos-main">
              <label class="defi-pos-check-wrap" title="Include in Sweep">
                <input type="checkbox" class="defi-pos-chk" data-defi-chk="${escHtml(a.id)}" ${checked ? 'checked' : ''} ${pos.preflightLevel === 'blocked' ? 'disabled' : ''} aria-label="Select ${escHtml(pos.routeLine)}" />
              </label>
              <div class="defi-pos-body">
                <div class="defi-pos-route-line">
                  <img src="${escHtml(pos.chainLogo)}" width="15" height="15" alt="" class="chain-logo-xs" />
                  <span class="defi-route-text">${escHtml(pos.routeLine)}</span>
                </div>
                <div class="defi-pos-badges">
                  <span class="defi-exit-badge ${badgeClass}">${uiIcon(pos.badgeIcon, 12)}<span>${escHtml(pos.badgeText)}</span></span>
                  ${
                    pos.category === 'blocked'
                      ? ''
                      : `<span class="defi-status-pill ${statusClass}">${uiIcon(pos.preflightIcon, 12)}<span>${escHtml(pos.preflightLabel)}</span></span>`
                  }
                </div>
                ${
                  pos.warningReason
                    ? `<div class="defi-pos-warning is-${escHtml(pos.preflightLevel)}">${escHtml(pos.warningReason)}</div>`
                    : ''
                }
                <details class="defi-tech-details pro-only">
                  <summary>Technical details</summary>
                  <div class="defi-tech-grid">${techDetailsRows}</div>
                </details>
              </div>
              <div class="defi-pos-right">
                <strong class="defi-pos-usd">${escHtml(usdStr)}</strong>
                <span class="muted-xs">${escHtml(netSubStr)}</span>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    const flashUnwindCandidate = grp.positions.find(
      (p) =>
        p.category === 'debt_guard' &&
        !p.isReady &&
        /aave|neverland|hyperlend|hypurrfi|spark|seamless|lendle|zerolend|kinza|radiant|tydro|compound|venus|benqi|moonwell|mendi|morpho/i.test(
          String(p.asset?.protocol || grp.name || '')
        )
    );
    const inferFlashFamily = (protoStr) => {
      const s = String(protoStr || '').toLowerCase();
      if (s.includes('aave v2')) return 'aave_v2';
      if (s.includes('compound v2') || s.includes('venus') || s.includes('benqi') || s.includes('moonwell') || s.includes('mendi')) return 'compound_v2';
      if (s.includes('compound')) return 'compound_v3';
      if (s.includes('morpho')) return 'morpho_blue';
      return 'aave_v3';
    };

    const headerActionHtml =
      grp.readyCount > 0
        ? `<button
            type="button"
            class="btn-outline-sm defi-proto-extract-btn"
            data-extract-protocol="${escHtml(grp.name)}"
          >Extract ${escHtml(grp.name)}</button>`
        : flashUnwindCandidate
        ? `<div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
            <button
              type="button"
              class="btn-outline-sm defi-proto-extract-btn"
              data-flash-unwind-chain="${escHtml(flashUnwindCandidate.asset.chain)}"
              data-flash-unwind-pool="${escHtml(flashUnwindCandidate.asset.protocolAddress || '')}"
              data-flash-unwind-family="${escHtml(inferFlashFamily(flashUnwindCandidate.asset.protocol || grp.name))}"
              data-flash-unwind-proto="${escHtml(grp.name)}"
            >Flash Unwind ($0 Upfront)</button>
            ${
              grp.protocolUrl
                ? `<a
                    class="btn-outline-sm defi-proto-extract-btn"
                    href="${escHtml(grp.protocolUrl)}"
                    target="_blank"
                    rel="noopener noreferrer"
                    style="text-decoration:none; display:inline-flex; align-items:center;"
                  >Manage</a>`
                : ''
            }
          </div>`
        : grp.protocolUrl
        ? `<a
            class="btn-outline-sm defi-proto-extract-btn"
            href="${escHtml(grp.protocolUrl)}"
            target="_blank"
            rel="noopener noreferrer"
            style="text-decoration:none; display:inline-flex; align-items:center;"
          >Manage on ${escHtml(grp.name)}</a>`
        : `<button
            type="button"
            class="btn-outline-sm defi-proto-extract-btn"
            disabled
          >Unavailable</button>`;

    return `
      <div class="defi-protocol-group" data-protocol-group="${escHtml(grp.name)}">
        <div class="defi-proto-head">
          <div class="defi-proto-id">
            <span class="defi-proto-logo-tile">
              <img src="${escHtml(grp.logo)}" width="20" height="20" alt="" class="defi-proto-logo-img" />
            </span>
            <div class="defi-proto-meta">
              <strong>${escHtml(grp.name)}</strong>
              <span class="muted-xs tabular-nums">${grp.positions.length} ${grp.positions.length === 1 ? 'position' : 'positions'} · $${grp.totalUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}</span>
            </div>
          </div>
          ${headerActionHtml}
        </div>
        <div class="defi-pos-list">${posRowsHtml}</div>
      </div>
    `;
  };

  const readyHtml = readyGroups.map(renderGroupCard).join('');
  const unavailableHtml = unavailableGroups.length
    ? `<details class="defi-unavailable-details"${unavailablePositionsCount <= 2 ? ' open' : ''}>
        <summary>
          <span>Show ${unavailablePositionsCount} unavailable ${unavailablePositionsCount === 1 ? 'position' : 'positions'}</span>
          <span class="muted-xs">${unavailableGroups.length} ${unavailableGroups.length === 1 ? 'protocol' : 'protocols'}</span>
        </summary>
        <div class="defi-unavailable-body">${unavailableGroups.map(renderGroupCard).join('')}</div>
      </details>`
    : '';

  groupsHost.innerHTML = `${readyHtml}${unavailableHtml}`;

  groupsHost.querySelectorAll('.defi-proto-logo-img').forEach((img) => {
    img.addEventListener('error', () => {
      if (!img.src.endsWith('/logos/vault.svg')) img.src = '/logos/vault.svg';
    });
  });

  // Wire checkboxes inside DeFi panel to stay 100% synced with selectedAssetIds & plan
  groupsHost.querySelectorAll('.defi-pos-chk').forEach((chk) => {
    chk.addEventListener('change', () => {
      const id = chk.dataset.defiChk;
      if (chk.checked) selectedAssetIds.add(id);
      else selectedAssetIds.delete(id);
      recomputePlan();
    });
  });

  // Wire per-protocol 1-click Extract buttons
  groupsHost.querySelectorAll('[data-extract-protocol]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const protoName = btn.dataset.extractProtocol;
      const protoReady = normalized
        .filter((n) => n.protocolGroup === protoName && n.isReady)
        .map((n) => n.asset);
      extractDefiAssets(protoReady, protoName);
    });
  });

  // Wire Flash-Loan Self-Unwind ($0 Upfront) buttons for ALL 5 lending families & forks
  groupsHost.querySelectorAll('[data-flash-unwind-chain]').forEach((btn) => {
    btn.addEventListener('click', () => {
      executeAaveFlashUnwind({
        chain: btn.dataset.flashUnwindChain,
        poolAddress: btn.dataset.flashUnwindPool || undefined,
        protocolFamily: btn.dataset.flashUnwindFamily || 'aave_v3',
        protocolName: btn.dataset.flashUnwindProto || 'Aave v3',
        triggerBtn: btn,
      });
    });
  });
}

async function executeAaveFlashUnwind({ chain, poolAddress, protocolFamily = 'aave_v3', protocolName, triggerBtn }) {
  const scannedAddr = currentScan?.walletAddress || currentScan?.address;
  const userAddress =
    getConnectedEvmAddress() ||
    (scannedAddr && /^0x[0-9a-fA-F]{40}$/.test(scannedAddr)
      ? scannedAddr
      : null);
  if (!userAddress) {
    showToast('Connect or scan an EVM wallet first to quote Flash Unwind.');
    return;
  }
  const origText = triggerBtn?.textContent || 'Flash Unwind ($0 Upfront)';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Quoting Flash Unwind…';
  }
  try {
    const fKey = buildFlashUnwindPrewarmKey(chain, poolAddress, protocolFamily, userAddress);
    const warmPlan = await workspacePrewarmer.consumeFlashUnwindPlan(fKey);
    const plan =
      warmPlan ||
      (await api('/api/defi/flash-unwind-plan', {
        method: 'POST',
        body: JSON.stringify({
          chain,
          poolAddress,
          protocolFamily,
          userAddress,
        }),
      }));
    if (!plan?.supported) {
      showToast(plan?.reason || `Flash Unwind unavailable on ${protocolName}.`);
      return;
    }

    const debtSummary = (plan.activeDebts || [])
      .map((d) => `${d.debtUi} ${d.symbol}`)
      .join(' + ');
    const netSummary = (plan.estimatedNetSurplus || [])
      .map((s) => `${s.amountUi} ${s.symbol}`)
      .join(' + ');
    const feePct = (Number(plan.flashLoanPremiumBps || 0) / 100).toFixed(2);

    if (plan.previewOnly || !Array.isArray(plan.transactions) || plan.transactions.length === 0) {
      const routeHint =
        plan.swaps?.length > 0
          ? ` via ${plan.swaps[0].provider} (${plan.swaps[0].amountInUi} ${plan.swaps[0].tokenInSymbol} → ${plan.swaps[0].expectedOutUi} ${plan.swaps[0].tokenOutSymbol})`
          : '';
      const depStatus = plan.deploymentStatus;
      const depHint =
        depStatus?.status === 'needs_deploy'
          ? depStatus.deployNote ||
            (depStatus.deployCommand
              ? `Contract needs on-demand deploy (${depStatus.deployCommand}).`
              : `TurgaliumFlashUnwind not yet deployed on ${depStatus.chainName || plan.chainName}.`)
          : `Deploy TurgaliumFlashUnwind & set TURGALIUM_FLASH_UNWIND_${String(chain).toUpperCase()} to sign live.`;
      showToast(
        `Flash Unwind quote ready on ${plan.chainName}: clears ${debtSummary} (${feePct}% pool fee${routeHint}) → returns ${netSummary || 'net equity'}. ${depHint}`,
        9000
      );
      return;
    }

    const connectedEvm = getConnectedEvmAddress();
    if (!connectedEvm) {
      showToast('Connect your EVM wallet to sign the Flash Unwind transaction.');
      openWalletModal('evm');
      return;
    }

    // Unified Gas Handling: if target chain has $0 / insufficient native gas (or user chose Gasless 1-Sig),
    // automatically use (A) $0-Gas Sponsored Flash Unwind (relayer pays gas, reimbursed <= signed cap from surplus)
    // OR (B) 1-Click Relay Cross-Chain Gas Refuel from any funded chain in the user's wallet (1–4s).
    const needsNativeGas =
      plan.nativeGasStatus &&
      !plan.nativeGasStatus.hasEnoughGas &&
      !plan.nativeGasStatus.gasUnknown;
    const preferSponsored =
      Boolean(plan.sponsoredUnwind?.available) &&
      (needsNativeGas || executionMode === 'gasless');

    if (preferSponsored && plan.sponsoredUnwind) {
      const sp = plan.sponsoredUnwind;
      const signedPermits = [];
      for (const permReq of sp.permitRequests || []) {
        if (triggerBtn) {
          triggerBtn.textContent = `Sign $0-Gas Permit (${permReq.symbol})…`;
        }
        const permSig = await signGaslessTypedData(permReq.typedData, plan.chainId, {
          expectedFrom: connectedEvm,
          expectedVerifyingContract: permReq.token,
          expectedRecipient: connectedEvm,
        });
        signedPermits.push({
          token: permReq.token,
          value: permReq.value,
          deadline: permReq.deadline,
          signature: permSig,
        });
      }

      if (triggerBtn) {
        triggerBtn.textContent = `Sign $0-Gas Unwind (${plan.chainName})…`;
      }
      const intentSig = await signGaslessTypedData(sp.typedData, plan.chainId, {
        expectedFrom: connectedEvm,
        expectedVerifyingContract: plan.flashUnwindContract || plan.contractAddress || undefined,
        expectedRecipient: connectedEvm,
      });

      if (triggerBtn) {
        triggerBtn.textContent = `Relaying $0-Gas Unwind (${plan.chainName})…`;
      }
      const relayRes = await api('/api/defi/flash-unwind-sponsor-submit', {
        method: 'POST',
        body: JSON.stringify({
          chain: plan.chain,
          userAddress: connectedEvm,
          protocolFamily: plan.lendingFamily || protocolFamily,
          universalParams: sp.universalParams,
          permits: signedPermits,
          maxGasReimbursementRaw: sp.maxGasReimbursementRaw,
          nonce: sp.nonce,
          signature: intentSig,
        }),
      });
      if (!relayRes?.ok) {
        throw new Error(relayRes?.error || 'Sponsored Flash Unwind relay failed.');
      }
      showToast(
        `$0-Gas Sponsored Flash Unwind sent on ${plan.chainName}! Cleared ${debtSummary} → returning ${netSummary || 'net equity'} (gas paid from surplus, 0% Turgalium fee). Refreshing scan…`,
        8000
      );
      setTimeout(() => {
        runScan({ address: connectedEvm, refresh: true, autoOpen: true }).catch(() => {});
      }, 5000);
      return;
    }

    if (needsNativeGas) {
      const autoGas = await ensureChainGasAutomatically({
        targetChain: plan.chain,
        targetChainName: plan.chainName,
        targetSymbol: plan.nativeGasStatus?.nativeSymbol || 'gas',
        targetAddress: connectedEvm,
        shortfallUsd: plan.nativeGasStatus?.shortfallUsd || 0.35,
        onStatus: (msg) => {
          if (triggerBtn) triggerBtn.textContent = msg;
        },
      });
      if (!autoGas.ok) {
        showToast(
          autoGas.reason ||
            plan.nativeGasStatus?.reason ||
            `${plan.chainName} needs native gas to submit Flash Unwind.`,
          8000
        );
        return;
      }
    }

    if (triggerBtn) triggerBtn.textContent = `Confirm in Wallet (${plan.chainName})…`;
    const sendRes = await sendCallsWithFallback({
      chainId: plan.chainId,
      chain: plan.chain,
      chainName: plan.chainName,
      calls: plan.transactions.map((t) => ({
        to: t.to,
        data: t.data || '0x',
        value: t.value || '0x0',
        stepId: t.stepId,
        label: t.label,
      })),
      primaryProvider: 'aave_flash_unwind',
      expectedFrom: connectedEvm,
    });
    if (sendRes?.failed) {
      throw new Error(sendRes.failedReason || 'Flash Unwind transaction failed.');
    }
    showToast(
      `Flash Unwind sent on ${plan.chainName}! Cleared ${debtSummary} → returning ${netSummary || 'net equity'}. Refreshing scan…`,
      7000
    );
    const postRefreshMs = getAdaptivePollScheduleMs(plan.chain)[0] <= 300 ? 1800 : 3500;
    setTimeout(() => {
      runScan({ address: connectedEvm, refresh: true, autoOpen: true }).catch(() => {});
    }, postRefreshMs);
  } catch (err) {
    showToast(err?.message || 'Flash Unwind quote failed.');
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origText;
    }
  }
}

function buildUnlockedUnderlyingAssets(chain, withdrawnDefiAssets) {
  const chainUsdcMap = {
    ethereum: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    base: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    arbitrum: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    optimism: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    polygon: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    avalanche: '0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E',
  };

  const unlocked = [];
  for (const a of withdrawnDefiAssets) {
    const plan = a.defiExitPlan || {};
    const sym = String(plan.underlyingSymbol || a.underlyingSymbol || 'USDC');
    const addr =
      plan.underlyingAddress ||
      a.underlyingAddress ||
      (sym.toUpperCase() === 'USDC' ? chainUsdcMap[chain] : null);
    if (!addr) continue;
    const isUsdc = sym.toUpperCase() === 'USDC';
    unlocked.push({
      ...a,
      id: `${a.id}:unlocked`,
      kind: 'erc20',
      address: addr,
      symbol: sym,
      name: `${sym} (Unlocked from ${a.protocol || 'DeFi'})`,
      protocol: undefined,
      protocolAddress: undefined,
      defiExitPlan: undefined,
      action: isUsdc ? 'BRIDGE_DIRECT_USDC' : 'SELL_AND_BRIDGE',
      actionReason: `Automatically bridging unlocked ${sym} to Solana ${outputAsset}`,
      selectedByDefault: true,
    });
  }
  return unlocked;
}

async function extractDefiAssets(assetsToExtract, scopeTitle = 'DeFi Positions') {
  if (!currentScan || !assetsToExtract?.length) {
    showToast('No ready DeFi positions to extract.');
    return;
  }
  if (isSweepQueueRunning) {
    showToast('A sweep is already in progress.');
    return;
  }

  const srcSession = getActiveSourceWallet();
  const connectedSrc = srcSession?.address || null;
  if (!connectedSrc) {
    showToast('Connect your wallet to extract DeFi positions to Solana.');
    openWalletModal('evm');
    return;
  }

  const solDest = requireVerifiedSolanaDestination('extract DeFi positions');
  if (!solDest) return;

  const byChain = new Map();
  for (const a of assetsToExtract) {
    const list = byChain.get(a.chain) || [];
    list.push(a);
    byChain.set(a.chain, list);
  }

  const chains = Array.from(byChain.keys());
  const hasTwoStage = assetsToExtract.some((a) => normalizeDefiPosition(a, outputAsset).requiresTwoStep);

  isSweepQueueRunning = true;
  updateWalletButtons();
  try {
    const job = await createSweepJob({
      sourceWallet: connectedSrc,
      solanaDestination: solDest,
      outputAsset,
      bridgePreference: getActiveBridgePreference(),
      protocolFeeBps: getActiveProtocolFeeBps(),
      feeRecipientEvm: getActiveFeeRecipientEvm(),
      legs: chains.map((c) => {
        const list = byChain.get(c);
        const gross = list.reduce((s, x) => s + safeNum(x.grossUsd), 0);
        const explicitBps = getActiveProtocolFeeBps();
        const legFeeUsd =
          explicitBps !== undefined
            ? Number(((gross * explicitBps) / 10_000).toFixed(2))
            : computeTieredPreservationFee(gross).feeUsd;
        return {
          chain: c,
          chainName: list[0]?.chainName || c,
          assetCount: list.length,
          estimatedNetUsd: Math.max(0, Number((gross - legFeeUsd).toFixed(2))),
          estimatedFeeUsd: legFeeUsd,
        };
      }),
    });
    activeJobId = job.jobId;
    backgroundJobs.unshift(job);
    saveLocalSweepJobs();
    renderBackgroundAgentUI();

    initDefiStepper({
      title: `${scopeTitle} (${chains.length} ${chains.length === 1 ? 'chain' : 'chains'})`,
      mode: hasTwoStage ? 'two_stage' : 'atomic',
      jobId: job.jobId,
    });

    for (const chain of chains) {
      const stepRes = await executeChainBatchLive(chain, job.jobId, {
        overrideAssets: byChain.get(chain),
        defiGuided: true,
        scopeTitle,
      });
      if (stepRes?.userRejected) {
        showToast('Wallet signature rejected — aborted remaining DeFi chains.');
        break;
      }
    }
  } catch (err) {
    showToast(err?.message || 'Failed to start DeFi extraction.');
  } finally {
    isSweepQueueRunning = false;
    updateWalletButtons();
  }
}

function renderAssetList() {
  const host = document.getElementById('assetListBody');
  if (!host || !currentScan) return;

  document.getElementById('scanType').value = activeFilter;
  const filtered = currentScan.assets.filter((a) => {
    if (activeChainFilter !== 'all' && a.chain !== activeChainFilter) return false;
    if (activeFilter === 'defi') return isDefiAsset(a);
    if (activeFilter === 'dust')
      return (
        a.grossUsd > 0 &&
        a.grossUsd <= 25 &&
        a.kind !== 'defi_position' &&
        a.action !== 'SKIP_HONEYPOT' &&
        a.action !== 'SKIP_UNPRICED' &&
        a.action !== 'BURN_ZERO_LIQUIDITY'
      );
    if (activeFilter === 'liquid')
      return (
        (a.action === 'SELL_AND_BRIDGE' || a.action === 'BRIDGE_DIRECT_USDC') &&
        a.roiVerdict !== 'low_efficiency'
      );
    if (activeFilter === 'low_efficiency') return a.roiVerdict === 'low_efficiency';
    if (activeFilter === 'burn') return a.action === 'BURN_ZERO_LIQUIDITY';
    if (activeFilter === 'skipped')
      return (
        a.action === 'SKIP_HONEYPOT' ||
        a.action === 'SKIP_UNPRICED' ||
        a.action === 'SKIP_GAS_NEGATIVE' ||
        a.action === 'SKIP_NEGATIVE_ROI' ||
        a.roiVerdict === 'negative_roi'
      );
    return true;
  });

  if (!filtered.length) {
    host.innerHTML = `<div class="empty-state-msg" style="text-align:center; padding:32px 16px; color:var(--ink-2); font-size:15px; line-height:1.5;">No assets in this filter.</div>`;
    return;
  }

  // Sort actionable / selected / worth-it assets first, zero-value & blocked last
  const sorted = [...filtered].sort((a, b) => {
    const rank = (x) => {
      if (selectedAssetIds.has(x.id)) return 0;
      if (x.roiVerdict === 'worth_it') return 1;
      if (x.action === 'BRIDGE_DIRECT_USDC' || x.action === 'SELL_AND_BRIDGE' || x.action === 'WITHDRAW_AND_BRIDGE') return 2;
      if (x.grossUsd > 0 && x.action !== 'SKIP_HONEYPOT' && x.action !== 'SKIP_UNPRICED') return 3;
      return 4;
    };
    const dr = rank(a) - rank(b);
    if (dr !== 0) return dr;
    return Number(b.grossUsd || 0) - Number(a.grossUsd || 0);
  });

  host.innerHTML = sorted
    .map((a) => {
      const checked = selectedAssetIds.has(a.id);
      const defiNorm = isDefiAsset(a) ? normalizeDefiPosition(a, outputAsset) : null;
      const disabled =
        a.action === 'SKIP_HONEYPOT' ||
        a.action === 'SKIP_UNPRICED' ||
        Boolean(defiNorm && defiNorm.preflightLevel === 'blocked');
      const localProtoLogo = a.protocol ? getProtocolLogoPath(a.protocol) : null;
      const remoteProtoLogo = safeHttpUrl(a.protocolLogoUrl || a.defiExitPlan?.protocolLogoUrl);
      const protoLogo =
        localProtoLogo === '/logos/vault.svg' && remoteProtoLogo ? remoteProtoLogo : localProtoLogo;
      const chainLogo = getChainLogoPath(a.chain);
      const tokenLogo = getTokenLogoPath(a.symbol, a.chain);
      const mainLogo = protoLogo || tokenLogo;
      const showSubLogo = Boolean(mainLogo !== chainLogo);
      const usdStr =
        a.action === 'BURN_ZERO_LIQUIDITY'
          ? '$0.00'
          : a.action === 'SKIP_HONEYPOT'
          ? 'Blocked'
          : a.action === 'SKIP_UNPRICED'
          ? 'Unpriced'
          : `$${a.grossUsd.toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
      const fullBalStr = `${Number(a.uiBalance || 0).toLocaleString(undefined, { maximumFractionDigits: 6 })} ${a.symbol}`;
      const balStr = `${formatCompactBalance(a.uiBalance)} ${a.symbol}`;
      const debtBadge =
        defiNorm && defiNorm.category === 'debt_guard'
          ? `<span class="micro-pill is-warn">Debt Guard</span>`
          : defiNorm && defiNorm.category === 'cooldown'
          ? `<span class="micro-pill is-warn">Locked</span>`
          : a.aaveDebtUsd > 0
          ? `<span class="micro-pill is-danger">Debt Guard</span>`
          : '';
      const walletTag =
        currentScan?.unifiedWallets?.length > 1 && a.sourceWalletLabel
          ? `<span class="micro-pill">${escHtml(a.sourceWalletLabel)}</span>`
          : '';

      const rowTip = escHtml(formatRoiTooltip(a));
      const verdict = renderRoiVerdictBadge(a);
      const subMeta = defiNorm
        ? [defiNorm.protocolGroup, a.chainName, (isProMode() || defiNorm.preflightLevel !== 'verified') && defiNorm.preflightLabel].filter(Boolean).join(' · ')
        : isProMode() && a.name ? `${a.name} · ${a.chainName}` : a.chainName;
      return `
        <div class="asset-row ${checked ? 'is-checked' : ''} ${disabled ? 'is-blocked' : ''}" data-row-asset="${escHtml(a.id)}" title="${rowTip}">
          <input type="checkbox" class="asset-chk" data-asset-id="${escHtml(a.id)}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} aria-label="Select ${escHtml(a.symbol)} on ${escHtml(a.chainName)}" />
          <div class="asset-row-id">
            <span class="asset-logo-wrap">
              <img src="${escHtml(mainLogo)}" width="19" height="19" alt="" class="asset-logo-main" />
              ${showSubLogo ? `<img src="${escHtml(chainLogo)}" width="14" height="14" alt="" class="asset-logo-sub" />` : ''}
            </span>
            <div class="asset-row-name-col">
              <div class="asset-row-sym">
                <span>${escHtml(a.symbol)}</span>
                ${a.protocol && !defiNorm ? `<span class="muted-xs">${escHtml(a.protocol)}</span>` : ''}
                ${walletTag}
                ${debtBadge}
              </div>
              <div class="asset-row-meta">${escHtml(subMeta)}</div>
            </div>
          </div>
          <div class="asset-row-val-col">
            <div class="asset-row-usd">${escHtml(usdStr)}</div>
            <div class="asset-row-bal" title="${escHtml(fullBalStr)}">${escHtml(balStr)}</div>
          </div>
          ${verdict ? `<div class="asset-row-tag">${verdict}</div>` : ''}
        </div>
      `;
    })
    .join('');

  host.querySelectorAll('.asset-chk').forEach((chk) => {
    chk.addEventListener('click', (e) => e.stopPropagation());
    chk.addEventListener('change', () => {
      const id = chk.dataset.assetId;
      if (chk.checked) {
        selectedAssetIds.add(id);
        const matched = currentScan?.assets?.find((a) => a.id === id);
        if (matched?.action === 'BURN_ZERO_LIQUIDITY') {
          const burnEl = document.getElementById('burnToggle');
          if (burnEl && !burnEl.checked) burnEl.checked = true;
        }
      } else {
        selectedAssetIds.delete(id);
      }
      recomputePlan();
    });
  });

  host.querySelectorAll('[data-row-asset]').forEach((row) => {
    row.addEventListener('click', () => {
      const id = row.dataset.rowAsset;
      const chk = row.querySelector('.asset-chk');
      if (!chk || chk.disabled) return;
      chk.checked = !chk.checked;
      if (chk.checked) {
        selectedAssetIds.add(id);
        const matched = currentScan?.assets?.find((a) => a.id === id);
        if (matched?.action === 'BURN_ZERO_LIQUIDITY') {
          const burnEl = document.getElementById('burnToggle');
          if (burnEl && !burnEl.checked) burnEl.checked = true;
        }
      } else {
        selectedAssetIds.delete(id);
      }
      recomputePlan();
    });
  });
}

function renderChainQueueList() {
  const host = document.getElementById('chainQueueList');
  if (!host || !currentPlan) return;
  if (!currentPlan.legs.length) {
    host.innerHTML = '';
    return;
  }

  host.innerHTML = currentPlan.legs
    .map((leg) => {
      const chainMeta = currentScan.chains.find((c) => c.chain === leg.chain);
      const noGasBadge = chainMeta?.needsGasSponsorship
        ? `<span class="gas-warn-pill" title="Low native gas on ${escapeHtml(leg.chainName)} — use Gasless 1-Sig sponsored mode">No Gas · Sponsor</span>`
        : '';
      const legRoiPill =
        leg.roiVerdict === 'negative_roi'
          ? `<span class="roi-pill roi-neg" title="${escapeHtml(leg.breakEvenHint || '')}">Neg ROI</span>`
          : leg.roiVerdict === 'low_efficiency'
          ? `<span class="roi-pill roi-low">${safeNum(leg.effectiveCostPct).toFixed(0)}% fees</span>`
          : `<span class="roi-pill roi-worth">Worth It</span>`;
      const breakEvenHtml =
        leg.skippedNegativeRoi && leg.breakEvenHint
          ? `<div class="breakeven-banner mono">${escapeHtml(leg.breakEvenHint)}</div>`
          : '';
      const itemCount = safeInt(leg.defiExits) + safeInt(leg.swaps) + safeInt(leg.burns);
      const bridgedStr = safeNum(leg.bridgedUsdc).toLocaleString(undefined, { minimumFractionDigits: 2 });
      const darkCls = needsDarkLogoBacking(leg.chain) ? ' logo-dark-backing' : '';
      return `
      <div>
        <div class="chain-queue-item">
          <span class="inline-logo-row">
            <img src="${escapeHtml(getChainLogoPath(leg.chain))}" alt="" class="chain-logo-xs${darkCls}" />
            <strong>${escapeHtml(leg.chainName)}</strong>
            <span class="mono muted-xs">${itemCount} ${itemCount === 1 ? 'item' : 'items'}</span>
            ${legRoiPill}
            ${noGasBadge}
          </span>
          <span class="inline-logo-row">
            <span class="mono" style="font-weight:600;">$${escapeHtml(bridgedStr)}</span>
            <button type="button" class="chain-queue-run" data-exec-chain-batch="${escapeHtml(leg.chain)}" ${executingChains.has(leg.chain) ? 'disabled' : ''}>${executionMode === 'gasless' ? '1-Sig' : 'Run'}</button>
          </span>
        </div>
        ${breakEvenHtml}
      </div>
    `;
    })
    .join('');

  host.querySelectorAll('[data-exec-chain-batch]').forEach((btn) => {
    btn.addEventListener('click', () => {
      executeChainBatchLive(btn.dataset.execChainBatch);
    });
  });
}

function renderPreSignProofCard(proof) {
  const card = document.getElementById('preSignProofCard');
  if (!card) return;
  if (!proof) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  card.classList.toggle('is-safe', Boolean(proof.allChecksSafe && proof.hasEnoughNativeGas));
  card.classList.toggle('is-warn', !proof.allChecksSafe || !proof.hasEnoughNativeGas);

  const gasIcon = proof.hasEnoughNativeGas ? uiIcon('check', 12) : uiIcon('alert-triangle', 12);
  const gasLabel = proof.hasEnoughNativeGas
    ? `${proof.nativeBalanceUi} ${proof.nativeSymbol} (~$${safeNum(proof.nativeBalanceUsd).toFixed(2)})`
    : `Low gas (${proof.nativeBalanceUi} ${proof.nativeSymbol}) · Switch to Gasless 1-Sig`;
  const checkRows = (proof.checks || [])
    .slice(0, 6)
    .map((c) => {
      const markHtml =
        c.preflightStatus === 'verified'
          ? uiIcon('check', 12)
          : c.preflightStatus === 'reverted'
          ? uiIcon('x-circle', 12)
          : uiIcon('circle', 10);
      return `<div class="proof-check-row"><span class="proof-check-left">${markHtml}<span>${escapeHtml(c.assetSymbol)}: ${escapeHtml(c.summary)}</span></span><span class="mono muted-xs">${escapeHtml(c.preflightStatus)}</span></div>`;
    })
    .join('');

  const blockStr = proof.blockNumber ? safeInt(proof.blockNumber).toLocaleString() : 'live';
  const minNetStr = safeNum(proof.guaranteedMinNetUsd).toLocaleString(undefined, { minimumFractionDigits: 2 });
  const feePctStr = safeNum(proof.protocolFee?.feePercent).toString();
  const feeEstStr = safeNum(proof.protocolFee?.estimatedFeeUsd).toFixed(2);
  const haircutCount = safeInt(proof.haircutDroppedAssets?.length);

  const headerIcon = proof.allChecksSafe ? uiIcon('check-circle', 14) : uiIcon('alert-triangle', 14);
  const headerLabel = proof.allChecksSafe
    ? 'Pre-Sign Safety Check Passed'
    : proof.simulatedLive === false
    ? 'Pre-Flight Check Only (Offline)'
    : 'Simulation Warning';

  const techProofRows = [
    `<div class="proof-kv"><span>Verified Wallet</span><strong class="mono">${escapeHtml(shortAddr(proof.userAddress))}</strong></div>`,
    `<div class="proof-kv"><span>Block Snapshot</span><span class="mono">${escapeHtml(proof.chainName)} #${escapeHtml(blockStr)}</span></div>`,
    proof.proofDigestSha256
      ? `<div class="proof-kv"><span>Proof Digest</span><span class="mono">${escapeHtml(shortAddr(proof.proofDigestSha256))}</span></div>`
      : '',
    `<div class="proof-kv"><span>Protocol Fee (${escapeHtml(feePctStr)}%)</span><span class="mono">$${escapeHtml(feeEstStr)} (${escapeHtml(proof.protocolFee?.collectionMethod)})</span></div>`,
    proof.quotedCostBreakdown
      ? `<div class="proof-kv"><span>Estimated Cost Breakdown</span><span class="mono">${safeNum(proof.quotedCostBreakdown.effectiveCostPct).toFixed(1)}% · gas $${safeNum(proof.quotedCostBreakdown.estimatedGasUsd).toFixed(2)} + bridge/slippage $${safeNum(proof.quotedCostBreakdown.bridgeAndSlippageUsd).toFixed(2)}${safeNum(proof.quotedCostBreakdown.solanaAtaRentUsd) > 0 ? ` + account rent $${safeNum(proof.quotedCostBreakdown.solanaAtaRentUsd).toFixed(2)}` : ''}</span></div>`
      : '',
    proof.preSolanaSnapshot
      ? `<div class="proof-kv"><span>Solana Balance Snapshot</span><span class="mono">${safeNum(proof.preSolanaSnapshot.usdcBalance).toFixed(2)} USDC · slot #${safeInt(proof.preSolanaSnapshot.slot).toLocaleString()}</span></div>`
      : '',
  ]
    .filter(Boolean)
    .join('');

  card.innerHTML = `
    <div class="proof-head">
      <span class="proof-head-title">${headerIcon}<span>${headerLabel}</span></span>
      <span class="mono muted-xs">${escapeHtml(proof.chainName)}</span>
    </div>
    ${proof.simulationNote ? `<div class="breakeven-banner">${escapeHtml(proof.simulationNote)}</div>` : ''}
    <div class="proof-kv"><span>Guaranteed Minimum Output</span><strong class="mono">≥ $${escapeHtml(minNetStr)} ${escapeHtml(proof.outputAsset)}</strong></div>
    <div class="proof-kv"><span>Solana Destination</span><span class="proof-kv-val mono">${proof.mintRecipientVerified ? `${uiIcon('check', 13)}<span>Matched bit-for-bit</span>` : `${uiIcon('x-circle', 13)}<span>Mismatch</span>`}</span></div>
    <div class="proof-kv"><span>Network Gas</span><span class="proof-kv-val mono">${gasIcon}<span>${escapeHtml(gasLabel)}</span></span></div>
    ${
      haircutCount > 0
        ? `<div class="breakeven-banner">Safety filter skipped ${haircutCount} high-cost asset(s) (&gt;50% fee).</div>`
        : ''
    }
    <details class="more-details">
      <summary class="more-details-summary">Technical proof details &amp; certificate</summary>
      <div class="more-details-body">
        ${techProofRows}
        ${checkRows ? `<div class="proof-checks">${checkRows}</div>` : ''}
        <div style="display:flex; justify-content:flex-end; padding-top:4px;">
          <button type="button" class="text-action mono" id="downloadProofCertBtn">Download Proof Certificate (JSON) ↓</button>
        </div>
      </div>
    </details>
  `;
  document.getElementById('downloadProofCertBtn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(proof, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `turgalium-proof-${proof.chain}-${proof.proofId}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Downloaded cryptographic migration proof certificate.');
  });
}

async function runPreSignProof() {
  if (!currentScan || !currentPlan || !currentPlan.legs.length) {
    showToast('Select at least one asset to prove.');
    return;
  }
  const solDest = requireVerifiedSolanaDestination('run a pre-sign proof');
  if (!solDest) return;

  const targetChain =
    activeChainFilter !== 'all' && currentPlan.legs.some((l) => l.chain === activeChainFilter)
      ? activeChainFilter
      : currentPlan.legs[0].chain;
  const effectiveScan = buildEffectiveScanForPlan();
  const chainAssets = effectiveScan.assets.filter(
    (a) =>
      a.chain === targetChain &&
      selectedAssetIds.has(a.id) &&
      a.action !== 'SKIP_HONEYPOT' &&
      a.action !== 'SKIP_UNPRICED'
  );
  if (!chainAssets.length) return;

  const btn = document.getElementById('verifyProofBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = `Simulating ${targetChain} on live RPC…`;
  }
  try {
    const srcSession = getActiveSourceWallet();
    const userAddress = srcSession?.address || currentScan.walletAddress;
    const chainMeta = currentScan.chains.find((c) => c.chain === targetChain);

    const res = await api('/api/tx/simulate-proof', {
      method: 'POST',
      body: JSON.stringify({
        chain: targetChain,
        assets: chainAssets,
        userAddress,
        solanaDestination: solDest,
        outputAsset,
        bridgePreference: getActiveBridgePreference(),
        protocolFeeBps: getActiveProtocolFeeBps(),
        feeRecipientEvm: getActiveFeeRecipientEvm(),
        nativePriceUsd: chainMeta?.nativePriceUsd,
      }),
    });
    latestPreSignProof = res.proof;
    renderPreSignProofCard(res.proof);
    if (!res.proof.hasEnoughNativeGas && executionMode !== 'gasless') {
      setExecutionMode('gasless');
      showToast(`Low gas on ${res.proof.chainName} — switched to $0 Gasless 1-Sig Mode.`);
    } else {
      showToast(`Pre-sign proof verified on ${res.proof.chainName} (${shortAddr(res.proof.proofDigestSha256)}).`);
    }
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
    }
    updateFamilyChrome();
  }
}

function setExecutionMode(mode) {
  executionMode = mode === 'gasless' ? 'gasless' : 'direct';
  document.querySelectorAll('.mode-opt[data-exec-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.execMode === executionMode);
  });
  updateWalletButtons();
  renderChainQueueList();
}

function legStatusBadge(status) {
  if (status === 'landed' || status === 'attested') return { cls: 'tag-defi', iconName: 'check' };
  if (status === 'failed') return { cls: 'tag-burn', iconName: 'alert-triangle' };
  if (status === 'relaying' || status === 'confirming' || status === 'signing' || status === 'preparing') {
    return { cls: 'tag-sell', iconName: 'activity-dot' };
  }
  return { cls: 'tag-skip', iconName: 'circle' };
}

function syncReceiptButton() {
  const receipt = document.getElementById('openReceiptModalBtn');
  const hasTransfer = backgroundJobs.some((job) => job.legs?.length) || inFlightBridges.length > 0;
  receipt.hidden = !hasTransfer && !currentPlan?.legs?.length;
  receipt.querySelector('span').textContent = hasTransfer ? 'Share receipt' : 'Preview receipt';
}

function renderBackgroundAgentUI() {
  syncReceiptButton();
  const card = document.getElementById('agentStatusCard');
  const feed = document.getElementById('agentLegsFeed');
  const meta = document.getElementById('agentProgressMeta');
  const fill = document.getElementById('agentProgressFill');
  const pulse = document.getElementById('agentPulseDot');
  const dock = document.getElementById('bgAgentDock');
  const dockText = document.getElementById('bgAgentDockText');

  const activeJob =
    backgroundJobs.find((j) => j.jobId === activeJobId) || backgroundJobs[0] || null;

  const makeExplorerLink = (href, label) => {
    const a = document.createElement('a');
    a.className = 'explorer-link';
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    return a;
  };

  if (card && feed) {
    if (!activeJob) {
      card.classList.add('hidden');
    } else {
      card.classList.remove('hidden');
      const legs = Array.isArray(activeJob.legs) ? activeJob.legs : [];
      const doneCount = legs.filter(
        (l) => l.status === 'landed' || l.status === 'attested'
      ).length;
      const total = Math.max(1, legs.length);
      const pct = Math.round((doneCount / total) * 100);
      if (meta) {
        meta.textContent =
          activeJob.status === 'completed'
            ? `${doneCount}/${total} settled`
            : `${doneCount}/${total} chains · running`;
      }
      const shareAgentBtn = document.getElementById('agentShareReceiptBtn');
      if (shareAgentBtn) {
        const canShareJob = legs.some(
          (l) => l.status === 'landed' || l.status === 'attested' || l.status === 'relaying'
        );
        shareAgentBtn.classList.toggle('hidden', !canShareJob);
      }
      if (fill) fill.style.width = `${Math.max(activeJob.status === 'active' ? 12 : 0, pct)}%`;
      if (pulse) pulse.classList.toggle('is-idle', activeJob.status !== 'active');

      feed.replaceChildren();
      for (const leg of legs) {
        const b = legStatusBadge(leg.status);
        const row = document.createElement('div');
        row.className = 'agent-leg-row';

        const left = document.createElement('div');
        left.style.minWidth = '0';

        const top = document.createElement('div');
        top.className = 'inline-logo-row';
        const img = document.createElement('img');
        img.src = getChainLogoPath(leg.chain);
        img.alt = '';
        img.className = `chain-logo-xs${needsDarkLogoBacking(leg.chain) ? ' logo-dark-backing' : ''}`;
        const chainStrong = document.createElement('strong');
        chainStrong.textContent = String(leg.chainName || leg.chain || '');
        const usdSpan = document.createElement('span');
        usdSpan.className = 'mono muted-xs';
        usdSpan.textContent = `$${safeNum(leg.estimatedNetUsd).toLocaleString(undefined, { minimumFractionDigits: 2 })}`;
        top.append(img, chainStrong, usdSpan);

        const statusLine = document.createElement('div');
        statusLine.className = 'agent-leg-status';
        statusLine.append(document.createTextNode(String(leg.statusText || '')));

        const linkEls = [];
        const evmUrl = safeExplorerTxUrl(leg.explorerUrl, leg.evmTxHash);
        const solUrl = safeExplorerTxUrl('https://solscan.io', leg.solanaTxHash);
        if (evmUrl) linkEls.push(makeExplorerLink(evmUrl, 'EVM ↗'));
        if (solUrl) linkEls.push(makeExplorerLink(solUrl, 'Solscan ↗'));
        if (safeTxHash(leg.evmTxHash)) {
          const proveBtn = document.createElement('button');
          proveBtn.type = 'button';
          proveBtn.className = 'text-action pro-only';
          proveBtn.dataset.proveJobId = String(activeJob.jobId || '');
          proveBtn.dataset.proveChain = String(leg.chain || '');
          proveBtn.innerHTML = `${uiIcon('check', 12)}<span>Prove</span>`;
          proveBtn.addEventListener('click', () => {
            proveLegOnchain(activeJob.jobId, leg.chain, proveBtn);
          });
          linkEls.push(proveBtn);
        }
        if (
          (leg.status === 'attested' || leg.attestationStatus === 'complete') &&
          !leg.solanaTxHash &&
          safeTxHash(leg.evmTxHash)
        ) {
          const claimBtn = document.createElement('button');
          claimBtn.type = 'button';
          claimBtn.className = 'text-action';
          claimBtn.dataset.claimCctpJob = String(activeJob.jobId || '');
          claimBtn.dataset.claimCctpChain = String(leg.chain || '');
          claimBtn.textContent = 'Claim USDC on Solana';
          claimBtn.addEventListener('click', () => {
            claimCctpLegOnSolana(activeJob, leg, claimBtn);
          });
          linkEls.push(claimBtn);
        }
        if (linkEls.length) {
          statusLine.append(document.createTextNode(' · '));
          linkEls.forEach((el, idx) => {
            if (idx > 0) statusLine.append(document.createTextNode(' · '));
            statusLine.append(el);
          });
        }

        left.append(top, statusLine);

        const badge = document.createElement('span');
        badge.className = `action-tag ${b.cls}`;
        badge.innerHTML = uiIcon(b.iconName, 11);
        badge.appendChild(document.createTextNode(String(leg.status || '')));

        row.append(left, badge);
        feed.append(row);
      }
    }
  }

  // Floating bottom-right Background Agent Pill (visible whenever a job is active and user isn't on Sweep)
  if (dock && dockText) {
    const runningJob = backgroundJobs.find((j) => j.status === 'active');
    const siteVisible = !document.getElementById('siteShell')?.classList.contains('hidden');
    const showDock = Boolean(runningJob) && (siteVisible || activeView !== 'scanner');
    dock.classList.toggle('hidden', !showDock);
    if (runningJob) {
      const legs = Array.isArray(runningJob.legs) ? runningJob.legs : [];
      const done = legs.filter(
        (l) => l.status === 'landed' || l.status === 'attested'
      ).length;
      dockText.textContent = `Turgalium Agent · ${done}/${legs.length} chains settled`;
    }
  }

  // Activity Table (pure DOM construction — zero innerHTML injection sinks)
  const body = document.getElementById('liveExecLogBody');
  const statusMeta = document.getElementById('liveExecStatusMeta');
  if (body) {
    const trNodes = [];
    for (const job of backgroundJobs) {
      const legs = Array.isArray(job.legs) ? job.legs : [];
      for (const leg of legs) {
        const b = legStatusBadge(leg.status);
        const safeAssetCount = safeInt(leg.assetCount);
        const tr = document.createElement('tr');

        const tdChain = document.createElement('td');
        const titleDiv = document.createElement('div');
        titleDiv.className = 'asset-title inline-logo-row';
        const chainImg = document.createElement('img');
        chainImg.src = getChainLogoPath(leg.chain);
        chainImg.alt = '';
        chainImg.className = `chain-logo-xs${needsDarkLogoBacking(leg.chain) ? ' logo-dark-backing' : ''}`;
        const chainLabel = document.createElement('span');
        chainLabel.textContent = `${String(leg.chainName || leg.chain || '')} (${safeAssetCount} assets)`;
        titleDiv.append(chainImg, chainLabel);
        const subDiv = document.createElement('div');
        subDiv.className = 'asset-sub mono';
        subDiv.textContent = String(leg.statusText || '');
        tdChain.append(titleDiv, subDiv);

        const tdProv = document.createElement('td');
        tdProv.className = 'mono';
        tdProv.textContent = String(leg.provider || job.bridgePreference || '');

        const tdOut = document.createElement('td');
        tdOut.className = 'mono';
        tdOut.textContent = `$${safeNum(leg.estimatedNetUsd).toLocaleString(undefined, { minimumFractionDigits: 2 })} ${String(job.outputAsset || 'USDC')}`;

        const tdStat = document.createElement('td');
        const statBadge = document.createElement('span');
        statBadge.className = `action-tag ${b.cls}`;
        statBadge.textContent = String(leg.status || '');
        tdStat.append(statBadge);

        const tdLinks = document.createElement('td');
        tdLinks.className = 'mono activity-links-cell';
        const evmUrl = safeExplorerTxUrl(leg.explorerUrl, leg.evmTxHash);
        const solUrl = safeExplorerTxUrl('https://solscan.io', leg.solanaTxHash);
        let hasAny = false;
        if (evmUrl) {
          tdLinks.append(makeExplorerLink(evmUrl, 'EVM Tx ↗'));
          hasAny = true;
        } else {
          tdLinks.append(document.createTextNode('—'));
        }
        if (solUrl) {
          tdLinks.append(document.createTextNode(' · '), makeExplorerLink(solUrl, 'Solscan ↗'));
          hasAny = true;
        }
        if (leg.requiresSolanaClaim && safeTxHash(leg.evmTxHash)) {
          const cctpBtn = document.createElement('button');
          cctpBtn.type = 'button';
          cctpBtn.className = 'text-action pro-only';
          cctpBtn.dataset.checkCctpJob = String(job.jobId || '');
          cctpBtn.dataset.checkCctpChain = String(leg.chain || '');
          cctpBtn.textContent = 'Check CCTP Iris';
          cctpBtn.addEventListener('click', async () => {
            try {
              cctpBtn.textContent = 'Checking Iris…';
              const att = await api('/api/cctp/attestation', {
                method: 'POST',
                body: JSON.stringify({
                  chain: leg.chain,
                  txHash: leg.evmTxHash,
                  solanaDestination: job.solanaDestination,
                }),
              });
              await patchJobLeg(job.jobId, leg.chain, {
                status: att.attestationStatus === 'complete' ? 'attested' : 'relaying',
                statusText: att.nextStep,
                attestationStatus: att.attestationStatus,
              });
              await syncBackgroundJobs();
              showToast(att.nextStep);
            } catch (err) {
              showToast(err.message);
            } finally {
              cctpBtn.textContent = 'Check CCTP Iris';
            }
          });
          tdLinks.append(document.createTextNode(' · '), cctpBtn);
          hasAny = true;
        }
        if (
          (leg.status === 'attested' ||
            leg.attestationStatus === 'complete' ||
            leg.requiresSolanaClaim) &&
          !leg.solanaTxHash &&
          safeTxHash(leg.evmTxHash)
        ) {
          const claimBtn = document.createElement('button');
          claimBtn.type = 'button';
          claimBtn.className = 'text-action';
          claimBtn.dataset.claimCctpJob = String(job.jobId || '');
          claimBtn.dataset.claimCctpChain = String(leg.chain || '');
          claimBtn.textContent = 'Claim USDC on Solana';
          claimBtn.addEventListener('click', () => {
            claimCctpLegOnSolana(job, leg, claimBtn);
          });
          tdLinks.append(document.createTextNode(' · '), claimBtn);
          hasAny = true;
        }
        if (leg.status === 'landed' || leg.status === 'attested') {
          const receiptBtn = document.createElement('button');
          receiptBtn.type = 'button';
          receiptBtn.className = 'text-action';
          receiptBtn.textContent = 'Receipt';
          receiptBtn.addEventListener('click', () => {
            openReceiptModal(job);
          });
          tdLinks.append(document.createTextNode(' · '), receiptBtn);
          hasAny = true;
        }
        void hasAny;

        tr.append(tdChain, tdProv, tdOut, tdStat, tdLinks);
        trNodes.push(tr);
      }
    }
    if (trNodes.length) {
      body.replaceChildren(...trNodes);
      if (statusMeta) statusMeta.textContent = `${backgroundJobs.length} job(s) · ${trNodes.length} chain leg(s)`;
    } else {
      if (emptyTransferRow && !body.contains(emptyTransferRow)) body.replaceChildren(emptyTransferRow);
      if (statusMeta) statusMeta.textContent = 'No active jobs';
    }
  }
}

function loadLocalSweepJobs() {
  try {
    const raw = window.localStorage?.getItem(LOCAL_SWEEP_JOBS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((j) => j && typeof j.jobId === 'string' && Array.isArray(j.legs))
      .slice(0, LOCAL_SWEEP_JOBS_MAX_ITEMS);
  } catch {
    return [];
  }
}

function saveLocalSweepJobs() {
  try {
    const localJobs = backgroundJobs
      .filter((j) => j && typeof j.jobId === 'string' && j.jobId.startsWith('local_'))
      .slice(0, LOCAL_SWEEP_JOBS_MAX_ITEMS);
    window.localStorage?.setItem(LOCAL_SWEEP_JOBS_STORAGE_KEY, JSON.stringify(localJobs));
  } catch {
    // ignore storage quota errors
  }
}

function buildLocalSweepJob(payload) {
  const now = new Date().toISOString();
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const legs = (Array.isArray(payload?.legs) ? payload.legs : []).map((l, idx) => ({
    legId: l.legId || `${l.chain || 'chain'}_${idx}`,
    chain: l.chain,
    chainName: l.chainName || l.chain,
    assetCount: safeInt(l.assetCount),
    estimatedNetUsd: safeNum(l.estimatedNetUsd),
    estimatedFeeUsd: safeNum(l.estimatedFeeUsd),
    status: 'queued',
    statusText: 'Ready for wallet signature',
    updatedAt: now,
  }));
  return {
    jobId: `local_${rand}`,
    localOnly: true,
    status: legs.length ? 'active' : 'completed',
    createdAt: now,
    updatedAt: now,
    sourceWallet: payload?.sourceWallet || '',
    solanaDestination: payload?.solanaDestination || '',
    outputAsset: payload?.outputAsset || 'USDC',
    bridgePreference: payload?.bridgePreference || 'auto',
    protocolFeeBps: safeInt(payload?.protocolFeeBps ?? 0),
    legs,
  };
}

async function createSweepJob(payload) {
  if (canAccessAdminRoutes()) {
    try {
      const serverJob = await api('/api/jobs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (serverJob && serverJob.jobId) return serverJob;
    } catch {
      // Fall back to non-custodial local browser tracking if server job store is locked/unavailable
    }
  }
  const localJob = buildLocalSweepJob(payload);
  return localJob;
}

function checkJobCompletionAndUi(jobsList) {
  for (const job of jobsList) {
    if (!job?.jobId) continue;
    if (job.status === 'active') {
      observedActiveJobIds.add(job.jobId);
    } else if (
      job.status === 'completed' &&
      observedActiveJobIds.has(job.jobId) &&
      !shownReceiptJobIds.has(job.jobId) &&
      Array.isArray(job.legs) &&
      job.legs.some((l) => l.status === 'landed' || l.status === 'attested')
    ) {
      shownReceiptJobIds.add(job.jobId);
      openReceiptModal(job);
    }
  }

  if (defiStepperState?.jobId) {
    const tracked = jobsList.find((j) => j.jobId === defiStepperState.jobId);
    if (tracked) {
      const allSettled =
        tracked.legs.length > 0 &&
        tracked.legs.every((l) => l.status === 'landed' || l.status === 'attested');
      const anyFailed = tracked.legs.some((l) => l.status === 'failed');
      const solLeg = tracked.legs.find((l) => l.solanaTxHash);
      if (allSettled) {
        updateDefiStepperStep(
          'confirm',
          {
            status: 'done',
            detail: `Settled on Solana (${tracked.legs.length}/${tracked.legs.length} chains confirmed)`,
            txUrl: safeExplorerTxUrl('https://solscan.io', solLeg?.solanaTxHash) || undefined,
            txLabel: 'Solscan ↗',
          },
          { active: false, dismissible: true }
        );
      } else if (anyFailed && !defiStepperState.dismissible) {
        updateDefiStepperStep('confirm', { status: 'failed', detail: 'Check Activity for leg status' }, { active: false, dismissible: true });
      }
    }
  }
}

function applyLocalJobLegPatch(jobId, chain, patch) {
  const job = backgroundJobs.find((j) => j && j.jobId === jobId);
  if (!job || !Array.isArray(job.legs)) return null;
  const now = new Date().toISOString();
  const leg = job.legs.find((l) => l.chain === chain || (patch?.legId && l.legId === patch.legId));
  if (leg) {
    Object.assign(leg, patch, { updatedAt: now });
  }
  const terminal = new Set(['landed', 'attested', 'failed']);
  const allDone = job.legs.length > 0 && job.legs.every((l) => terminal.has(l.status));
  job.status = allDone ? 'completed' : 'active';
  job.updatedAt = now;
  saveLocalSweepJobs();
  renderBackgroundAgentUI();
  if (patch && (patch.evmTxHash || patch.status === 'landed' || patch.status === 'attested' || patch.status === 'failed')) {
    reconcileJobsIntoInflightBridges(backgroundJobs);
  }
  checkJobCompletionAndUi(backgroundJobs);
  return job;
}

async function syncBackgroundJobs() {
  if (!canAccessAdminRoutes()) {
    if (!backgroundJobs.length) {
      const persisted = loadLocalSweepJobs();
      if (persisted.length) {
        backgroundJobs = persisted;
      }
    }
    renderBackgroundAgentUI();
    reconcileJobsIntoInflightBridges(backgroundJobs);
    checkJobCompletionAndUi(backgroundJobs);
    return;
  }
  try {
    const res = await api('/api/jobs');
    const serverJobs = Array.isArray(res.jobs) ? res.jobs : [];
    const localOnly = backgroundJobs.filter((j) => j?.jobId?.startsWith('local_'));
    backgroundJobs = [...localOnly, ...serverJobs];
    renderBackgroundAgentUI();
    reconcileJobsIntoInflightBridges(backgroundJobs);
    checkJobCompletionAndUi(backgroundJobs);

    const hasActive = backgroundJobs.some((j) => j.status === 'active');
    if (hasActive && !bgPollTimer) {
      bgPollTimer = setInterval(() => {
        if (!document.hidden) syncBackgroundJobs();
      }, 3000);
    } else if (!hasActive && bgPollTimer) {
      clearInterval(bgPollTimer);
      bgPollTimer = null;
      refreshSolanaBalance();
    }
  } catch {
    // non-fatal background sync error
  }
}

async function patchJobLeg(jobId, chain, patch) {
  if (!jobId) return;
  applyLocalJobLegPatch(jobId, chain, patch);
  if (!canAccessAdminRoutes() || String(jobId).startsWith('local_')) {
    return;
  }
  try {
    const updated = await api(`/api/jobs/${encodeURIComponent(jobId)}/leg`, {
      method: 'POST',
      body: JSON.stringify({ chain, ...patch }),
    });
    const idx = backgroundJobs.findIndex((j) => j.jobId === updated.jobId);
    if (idx >= 0) backgroundJobs[idx] = updated;
    else backgroundJobs.unshift(updated);
    renderBackgroundAgentUI();
    checkJobCompletionAndUi(backgroundJobs);
  } catch {
    // ignore transient job patch errors (local state already updated)
  }
}

async function waitForEvmReceipt(chain, txHash, maxAttempts = 18) {
  const schedule = getAdaptivePollScheduleMs(chain);
  for (let i = 0; i < maxAttempts; i++) {
    const delayMs = schedule[Math.min(i, schedule.length - 1)] ?? 1200;
    await new Promise((r) => setTimeout(r, delayMs));
    try {
      const st = await api('/api/tx/status', {
        method: 'POST',
        body: JSON.stringify({ chain, txHash }),
      });
      if (st.evmConfirmed || st.evmFailed) return st;
    } catch {
      // Keep polling
    }
  }
  return null;
}

async function proveLegOnchain(jobId, chain, btnEl = null) {
  const job = backgroundJobs.find((j) => j.jobId === jobId);
  const leg = job?.legs.find((l) => l.chain === chain);
  if (!job || !leg?.evmTxHash) return;
  if (btnEl) btnEl.textContent = 'Proving…';
  try {
    const proof = await api('/api/tx/prove', {
      method: 'POST',
      body: JSON.stringify({
        chain,
        txHash: leg.evmTxHash,
        userAddress: job.sourceWallet,
        solanaDestination: job.solanaDestination,
        requestId: leg.requestId,
        provider: leg.provider,
        feeRecipientEvm: job.feeRecipientEvm,
        preSolanaUsdc: latestPreSignProof?.preSolanaSnapshot?.usdcBalance ?? solanaBalances?.usdcBalance,
        preSolanaSol: latestPreSignProof?.preSolanaSnapshot?.solBalance ?? solanaBalances?.solBalance,
      }),
    });
    const deltaPart =
      proof.solanaDeltaProof?.deltaUsdc > 0
        ? ` · +${proof.solanaDeltaProof.deltaUsdc} USDC verified on Solana`
        : '';
    await patchJobLeg(jobId, chain, {
      status: proof.verified ? 'landed' : leg.status,
      solanaTxHash: proof.bridgeProof?.solanaTxHash || leg.solanaTxHash,
      statusText: `${proof.summary}${deltaPart} (${shortAddr(proof.proofDigestSha256)})`,
    });
    showToast(proof.summary);
  } catch (err) {
    showToast(err.message);
  } finally {
    if (btnEl) btnEl.innerHTML = `${uiIcon('check', 12)}<span>Prove</span>`;
  }
}

async function claimCctpLegOnSolana(job, leg, btnEl = null) {
  if (!job || !leg?.evmTxHash) return;
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Preparing Claim…';
  }
  try {
    let solPayer = getConnectedSolanaAddress();
    if (!solPayer) {
      const avail = listAvailableSolanaWallets();
      if (avail.length) {
        const conn = await connectSolanaWallet();
        solPayer = conn?.address || getConnectedSolanaAddress();
        updateWalletButtons();
      }
    }

    const claimPlan = await api('/api/cctp/solana-claim-tx', {
      method: 'POST',
      body: JSON.stringify({
        chain: leg.chain,
        txHash: leg.evmTxHash,
        solanaDestination: job.solanaDestination,
        payer: solPayer || job.solanaDestination,
      }),
    });

    if (btnEl) btnEl.textContent = 'Sign in Solana Wallet…';
    const result = await claimCctpOnSolana(claimPlan, {
      expectedSolanaDestination: job.solanaDestination,
      autoConnect: true,
    });

    await patchJobLeg(job.jobId, leg.chain, {
      status: 'landed',
      solanaTxHash: result.signature,
      attestationStatus: 'claimed',
      statusText: `Claimed ${safeNum(claimPlan.amountUsdc).toFixed(2)} USDC on Solana (${result.walletName})`,
    });
    upsertInflightBridge({
      chain: leg.chain,
      chainName: leg.chainName || leg.chain,
      provider: leg.provider || 'cctp',
      txHash: leg.evmTxHash,
      jobId: job.jobId || '',
      solanaDestination: job.solanaDestination || '',
      outputAsset: job.outputAsset || 'USDC',
      amountUsd: safeNum(claimPlan.amountUsdc) || safeNum(leg.estimatedNetUsd),
      requiresSolanaClaim: true,
      status: 'landed',
      attestationStatus: 'claimed',
      solanaTxHash: result.signature,
      statusText: `Claimed ${safeNum(claimPlan.amountUsdc).toFixed(2)} USDC on Solana`,
    });
    await syncBackgroundJobs();
    refreshSolanaBalance({ refresh: true });
    window.dispatchEvent(
      new CustomEvent('turgalium:solana-mutated', {
        detail: { address: job.solanaDestination || '', reason: 'cctp_claim', ts: Date.now() },
      })
    );
    showToast(
      `Claimed ${safeNum(claimPlan.amountUsdc).toFixed(2)} USDC on Solana (${shortAddr(result.signature)}).`
    );
  } catch (err) {
    if (isUserRejectedError(err)) {
      showToast('Solana CCTP claim signature cancelled in wallet.');
    } else if (Array.isArray(err?.fallbackInstructions) && err.fallbackInstructions.length) {
      const fallbackNote = `${err.message} ${err.fallbackInstructions[0]}`;
      await patchJobLeg(job.jobId, leg.chain, {
        status: leg.status === 'attested' ? 'attested' : 'relaying',
        statusText: fallbackNote,
      });
      showToast(fallbackNote);
    } else {
      showToast(err?.message || 'Could not claim CCTP USDC on Solana.');
    }
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = 'Claim USDC on Solana';
    }
  }
}

async function executeGaslessIntentChain(chain, jobId, chainAssets, userAddress, solDest) {
  const legFamily =
    chainAssets[0]?.family ||
    (currentScan.family && currentScan.family !== 'mixed' ? currentScan.family : activeFamily);
  const isNonEvm = legFamily !== 'evm';

  await patchJobLeg(jobId, chain, {
    status: 'preparing',
    provider: 'gasless_intent',
    statusText: 'Preparing 1-signature gasless sweep intent ($0 user gas)…',
  });
  const intent = await api('/api/relayer/prepare-intent', {
    method: 'POST',
    body: JSON.stringify({
      chain,
      assets: chainAssets,
      userAddress,
      solanaDestination: solDest,
      outputAsset,
      protocolFeeBps: getActiveProtocolFeeBps(),
      feeRecipientEvm: getActiveFeeRecipientEvm(),
    }),
  });
  if (!isNonEvm && (intent.previewOnly || (!intent.typedData && !intent.signPayload))) {
    const msg =
      intent.explanation ||
      'Gasless relayer is in preview mode (router/treasury not configured on this chain). Switch to Direct 1-Click mode.';
    await patchJobLeg(jobId, chain, {
      status: 'skipped',
      provider: intent.mode,
      statusText: msg,
    });
    showToast(msg);
    return;
  }
  await patchJobLeg(jobId, chain, {
    status: 'signing',
    provider: intent.mode,
    statusText: `Sign 1 gasless message ($0 gas · ${intent.coveredAssets.length} asset(s))…`,
  });
  const signOpts = {
    expectedFrom: userAddress,
    expectedSolanaDestination: solDest,
  };
  const signature = isNonEvm
    ? await signFamilyGaslessIntent(legFamily, intent, signOpts)
    : await signGaslessTypedData(intent.typedData || intent.signPayload, intent.chainId, signOpts);
  const receipt = await api('/api/relayer/submit', {
    method: 'POST',
    body: JSON.stringify({
      intentId: intent.intentId,
      chain,
      userAddress,
      solanaDestination: solDest,
      signature,
      deadline: intent.deadline,
    }),
  });
  const broadcasted = Boolean(receipt.broadcasted || (receipt.mode === 'relayer_submitted' && receipt.txHash));
  await patchJobLeg(jobId, chain, {
    status: broadcasted ? 'relaying' : 'queued',
    provider: intent.mode,
    evmTxHash: receipt.txHash,
    statusText: receipt.nextStep,
  });
  if (receipt.txHash) {
    const legEst = currentPlan?.legs?.find((l) => l.chain === chain);
    upsertInflightBridge({
      chain,
      chainName: legEst?.chainName || chainAssets[0]?.chainName || chain,
      provider: intent.mode || 'gasless_intent',
      txHash: receipt.txHash,
      jobId: jobId || '',
      solanaDestination: solDest,
      outputAsset,
      amountUsd: safeNum(legEst?.bridgedUsdc),
      assetCount: chainAssets.length,
      explorerUrl: currentScan?.chains?.find((c) => c.chain === chain)?.explorerUrl || '',
      requiresSolanaClaim: false,
      status: broadcasted ? 'relaying' : 'confirming',
      statusText: receipt.nextStep || 'Relaying gasless sweep to Solana…',
    });
  }
  showToast(receipt.nextStep);
}

async function sendCallsWithFallback({
  chainId,
  chain,
  chainName,
  calls,
  jobId,
  primaryProvider,
  stepLabelPrefix = '',
  expectedFrom,
  expectedSolanaDestination,
}) {
  const chainCap = isChainBatchSupported(chainId);
  let submittedHashes = [];
  let usedEip5792 = false;
  const shouldTryEip5792 =
    chainCap.supported || (chainCap.status === 'unknown' && calls.length > 1);

  const setHookStage = (activeStep, detail) => {
    activeStepHookStatus = activeStep ? { activeStep, detail } : null;
    renderStepHooksStrip();
  };

  try {
  if (shouldTryEip5792) {
    try {
      setHookStage('sign', `${stepLabelPrefix}Confirm 1 atomic batch (${calls.length} calls) on ${chainName}…`);
      await patchJobLeg(jobId, chain, {
        status: 'signing',
        provider: primaryProvider,
        callsBatched: calls.length,
        statusText: `${stepLabelPrefix}Confirm 1 batch (${calls.length} calls) in your wallet…`,
      });

      const { batchId } = await sendEip5792Batch({
        chainId,
        calls,
        expectedFrom,
        expectedSolanaDestination,
      });
      usedEip5792 = true;
      setHookStage('confirm', `${stepLabelPrefix}Confirming ${chainName} batch sub-second…`);

      await patchJobLeg(jobId, chain, {
        status: 'confirming',
        statusText: `${stepLabelPrefix}Batch submitted (${shortAddr(batchId)}) · confirming…`,
      });

      const settled = await waitForEip5792Batch(
        batchId,
        (upd) => {
          patchJobLeg(jobId, chain, {
            status: 'confirming',
            evmTxHash: upd.txHashes?.[0],
            statusText: `${stepLabelPrefix}Confirming on ${chainName}…`,
          });
        },
        { pollScheduleMs: getAdaptivePollScheduleMs(chain) }
      );

      submittedHashes = settled.txHashes || [];
      if (settled.failed) {
        return {
          failed: true,
          failedReason: `Batch ${settled.status || 'reverted'} onchain`,
          submittedHashes,
          usedEip5792,
        };
      }
      if (settled.status === 'TIMEOUT' || !settled.confirmed) {
        return {
          failed: false,
          timedOut: true,
          submittedHashes,
          usedEip5792,
        };
      }
    } catch (err) {
      if (isUserRejectedError(err)) throw err;
      if (!err?.unsupportedEip5792) throw err;
      showToast(`${chainName}: wallet lacks EIP-5792 — using sequential signing.`);
    }
  }

  if (!usedEip5792) {
    for (let i = 0; i < calls.length; i++) {
      const call = calls[i];
      setHookStage('sign', `${stepLabelPrefix}Step ${i + 1}/${calls.length} on ${chainName}: ${call.label}`);
      await patchJobLeg(jobId, chain, {
        status: 'signing',
        provider: primaryProvider,
        statusText: `${stepLabelPrefix}Sign step ${i + 1}/${calls.length}: ${call.label}`,
      });
      const txHash = await sendRealEvmTransaction(
        {
          chainId,
          to: call.to,
          data: call.data,
          value: call.value,
          gas: call.gas,
          stepId: call.stepId,
          solanaDestination: call.solanaDestination,
        },
        {
          expectedFrom,
          expectedSolanaDestination,
        }
      );
      submittedHashes.push(txHash);
      const needsMining = i < calls.length - 1;
      if (needsMining) {
        setHookStage('confirm', `${stepLabelPrefix}Confirming step ${i + 1}/${calls.length} sub-second…`);
        await patchJobLeg(jobId, chain, {
          status: 'confirming',
          evmTxHash: txHash,
          statusText: `${stepLabelPrefix}Waiting for step ${i + 1}/${calls.length} confirmation…`,
        });
        const receipt = await waitForEvmReceipt(chain, txHash);
        if (!receipt?.evmConfirmed || receipt.evmFailed) {
          const reason = receipt?.evmFailed
            ? `${stepLabelPrefix}Step ${i + 1}/${calls.length} (${call.label}) reverted onchain — aborted remaining steps.`
            : `${stepLabelPrefix}Step ${i + 1}/${calls.length} (${call.label}) did not confirm in time — aborted remaining steps.`;
          return {
            failed: true,
            failedReason: reason,
            submittedHashes,
            usedEip5792,
          };
        }
      }
    }
  }

  return { failed: false, timedOut: false, submittedHashes, usedEip5792 };
  } finally {
    setHookStage(null, '');
  }
}

function buildPrequoteFingerprint({
  chain,
  chainAssets,
  outputAsset: targetOut,
  solanaDestination,
  bridgePreference,
  protocolFeeBps,
  feeRecipientEvm,
  sourceAddress,
}) {
  const assetIds = Array.isArray(chainAssets)
    ? chainAssets
        .map((a) => String(a?.id || ''))
        .sort()
        .join(',')
    : '';
  return [
    String(chain || ''),
    String(sourceAddress || '').toLowerCase(),
    String(solanaDestination || '').trim(),
    String(targetOut || ''),
    String(bridgePreference || ''),
    String(protocolFeeBps ?? ''),
    String(feeRecipientEvm || '').toLowerCase(),
    assetIds,
  ].join('|');
}

async function executeChainBatchLive(chain, existingJobId = null, opts = {}) {
  if (!currentScan || !currentPlan) return;
  if (executingChains.has(chain)) {
    showToast(`${chain}: execution already in progress.`);
    return;
  }
  const effectiveScan = buildEffectiveScanForPlan();
  const overrideAssets = Array.isArray(opts?.overrideAssets) ? opts.overrideAssets : null;
  const chainAssets = overrideAssets
    ? overrideAssets.filter(
        (a) => a.chain === chain && a.action !== 'SKIP_HONEYPOT' && a.action !== 'SKIP_UNPRICED'
      )
    : effectiveScan.assets.filter(
        (a) =>
          a.chain === chain &&
          selectedAssetIds.has(a.id) &&
          a.action !== 'SKIP_HONEYPOT' &&
          a.action !== 'SKIP_UNPRICED'
      );
  if (!chainAssets.length) {
    showToast(`No selected assets on ${chain}.`);
    return;
  }

  const solDest = requireVerifiedSolanaDestination('sweep to Solana');
  if (!solDest) return;

  const isDefiGuided = Boolean(opts?.defiGuided || chainAssets.some(isDefiAsset));
  const bridgePreference = getActiveBridgePreference();
  const protocolFeeBps = getActiveProtocolFeeBps();
  const feeRecipientEvm = getActiveFeeRecipientEvm();
  const connectedEvm = getConnectedEvmAddress();
  const srcSession = getActiveSourceWallet();
  const userAddress = srcSession?.address || currentScan.walletAddress;
  const legSummary = currentPlan.legs.find((l) => l.chain === chain);

  executingChains.add(chain);
  renderChainQueueList();

  let jobId = existingJobId;
  try {
    if (!jobId) {
      const job = await createSweepJob({
        sourceWallet: userAddress,
        solanaDestination: solDest,
        outputAsset,
        bridgePreference,
        protocolFeeBps,
        feeRecipientEvm,
        legs: [
          {
            chain,
            chainName: legSummary?.chainName || chainAssets[0]?.chainName || chain,
            assetCount: chainAssets.length,
            estimatedNetUsd: legSummary?.bridgedUsdc ?? 0,
            estimatedFeeUsd: legSummary?.feeUsdc ?? 0,
          },
        ],
      });
      jobId = job.jobId;
      activeJobId = jobId;
      backgroundJobs.unshift(job);
      saveLocalSweepJobs();
      renderBackgroundAgentUI();
    }

    if (isDefiGuided && !defiStepperState) {
      const hasTwoStage = chainAssets.some((a) => isDefiAsset(a) && normalizeDefiPosition(a, outputAsset).requiresTwoStep);
      initDefiStepper({
        title: opts?.scopeTitle || `${legSummary?.chainName || chainAssets[0]?.chainName || chain} DeFi Exit`,
        mode: hasTwoStage ? 'two_stage' : 'atomic',
        jobId,
      });
    }

    await patchJobLeg(jobId, chain, {
      status: 'preparing',
      statusText: `Preparing ${chainAssets.length} asset(s) & live routes…`,
    });
    if (isDefiGuided) {
      updateDefiStepperStep('withdraw', {
        status: 'active',
        detail: `Preparing protocol withdrawal on ${legSummary?.chainName || chainAssets[0]?.chainName || chain}…`,
      });
    }

    const legFamily =
      chainAssets[0]?.family ||
      (currentScan.family && currentScan.family !== 'mixed' ? currentScan.family : activeFamily);
    const isNonEvm = legFamily !== 'evm';
    const legSession = isNonEvm ? getConnectedFamilyWallet(legFamily) : srcSession;
    const connectedSrc =
      (legFamily === 'cosmos' && legSession?.addressesByChain?.[chain]) ||
      legSession?.address ||
      null;
    if (isNonEvm) {
      const effectiveNonEvmAddr =
        connectedSrc || chainAssets[0]?.sourceWallet || userAddress;
      if (executionMode === 'gasless') {
        if (!connectedSrc) {
          await patchJobLeg(jobId, chain, {
            status: 'signing',
            statusText: `Connect ${legFamily.toUpperCase()} wallet to sign gasless sweep`,
          });
          openWalletModal('evm');
          return;
        }
        await executeGaslessIntentChain(chain, jobId, chainAssets, connectedSrc, solDest);
        if (isDefiGuided) {
          updateDefiStepperStep('withdraw', { status: 'done', detail: 'Signed 1-click withdrawal & bridge intent' });
          updateDefiStepperStep('bridge', { status: 'done', detail: `Relaying to Solana ${outputAsset}` });
          updateDefiStepperStep('confirm', { status: 'active', detail: 'Confirming arrival on Solana…' }, { dismissible: true });
        }
        return;
      }

      // Direct Native Non-EVM Conversion Mode (mirrors EVM/Rabby prepare-chain-batch -> native wallet execution!)
      const expectedNonEvmFp = buildPrequoteFingerprint({
        chain,
        chainAssets,
        outputAsset,
        solanaDestination: solDest,
        bridgePreference,
        protocolFeeBps,
        feeRecipientEvm: '',
        sourceAddress: effectiveNonEvmAddr,
      });
      const rawPrefetchedNonEvm = opts?.prequoter ? await opts.prequoter.getBatch(chain) : null;
      const prefetchedNonEvm =
        rawPrefetchedNonEvm && rawPrefetchedNonEvm.__prequoteFingerprint === expectedNonEvmFp
          ? rawPrefetchedNonEvm
          : null;
      const nonEvmBatch =
        prefetchedNonEvm ||
        (await api('/api/tx/prepare-chain-batch', {
          method: 'POST',
          body: JSON.stringify({
            chain,
            assets: chainAssets,
            userAddress: effectiveNonEvmAddr,
            solanaDestination: solDest,
            outputAsset,
            bridgePreference,
            protocolFeeBps,
            addressesByChain: legSession?.addressesByChain || undefined,
          }),
        }));

      if (!nonEvmBatch.calls?.length) {
        const skipReason =
          (nonEvmBatch.skippedAssets || []).map((s) => `${s.assetSymbol}: ${s.reason}`).join(' · ') ||
          nonEvmBatch.notes?.[0] ||
          `No live ${legFamily.toUpperCase()} → Solana conversion routes available`;
        await patchJobLeg(jobId, chain, {
          status: 'skipped',
          statusText: skipReason,
        });
        if (isDefiGuided) {
          updateDefiStepperStep('withdraw', { status: 'failed', detail: skipReason }, { active: false, dismissible: true });
        }
        showToast(skipReason);
        return;
      }

      if (!connectedSrc) {
        await patchJobLeg(jobId, chain, {
          status: 'signing',
          callsBatched: nonEvmBatch.calls.length,
          popupsSaved: nonEvmBatch.savings?.popupsSaved ?? 0,
          statusText: `${nonEvmBatch.calls.length} live ${nonEvmBatch.chainName} step(s) ready — connect ${legFamily.toUpperCase()} wallet to sign`,
        });
        openWalletModal('evm');
        return;
      }

      const primaryTracker = nonEvmBatch.bridgeTrackers?.[0];
      const execRes = await executeNonEvmDirectBatch(legFamily, nonEvmBatch, {
        expectedSolanaDestination: solDest,
        onStep: (idx, total, call) => {
          patchJobLeg(jobId, chain, {
            status: 'signing',
            provider: call.provider,
            callsBatched: total,
            statusText: `Confirm step ${idx + 1}/${total} in ${legSession?.walletName || legFamily.toUpperCase()}: ${call.label}`,
          });
        },
      });

      const primaryTxHash = execRes.txHashes?.[execRes.txHashes.length - 1];
      await patchJobLeg(jobId, chain, {
        status: 'relaying',
        provider: primaryTracker?.provider || execRes.mode,
        evmTxHash: primaryTxHash,
        requestId: primaryTracker?.requestId,
        requiresSolanaClaim: Boolean(primaryTracker?.requiresSolanaClaim),
        statusText: `Submitted on ${nonEvmBatch.chainName} (${primaryTracker?.estimatedOutput || outputAsset}) · tracking settlement to Solana…`,
      });
      if (primaryTxHash) {
        upsertInflightBridge({
          chain,
          chainName: nonEvmBatch.chainName || chain,
          provider: primaryTracker?.provider || execRes.mode || 'bridge',
          txHash: primaryTxHash,
          requestId: primaryTracker?.requestId || '',
          jobId: jobId || '',
          solanaDestination: solDest,
          outputAsset,
          amountUsd: safeNum(legSummary?.bridgedUsdc),
          assetCount: chainAssets.length,
          explorerUrl: currentScan?.chains?.find((c) => c.chain === chain)?.explorerUrl || '',
          requiresSolanaClaim: Boolean(primaryTracker?.requiresSolanaClaim),
          status: 'relaying',
          statusText: `Submitted on ${nonEvmBatch.chainName} · tracking settlement to Solana…`,
        });
      }
      if (isDefiGuided) {
        updateDefiStepperStep('withdraw', { status: 'done', detail: `Confirmed on ${nonEvmBatch.chainName}` });
        updateDefiStepperStep('bridge', { status: 'done', detail: `Relaying to Solana ${outputAsset}` });
        updateDefiStepperStep('confirm', { status: 'active', detail: 'Confirming arrival on Solana…' }, { dismissible: true });
      }
      showToast(`${nonEvmBatch.chainName}: conversion submitted → tracking arrival on Solana.`);
      return;
    }

    const hasSolanaSigner = Boolean(getConnectedSolanaAddress());
    const expectedEvmFp = buildPrequoteFingerprint({
      chain,
      chainAssets,
      outputAsset,
      solanaDestination: solDest,
      bridgePreference,
      protocolFeeBps,
      feeRecipientEvm,
      sourceAddress: connectedEvm || userAddress,
    });
    const rawPrefetchedEvmBatch =
      (opts?.prequoter ? await opts.prequoter.getBatch(chain) : null) ||
      (await workspacePrewarmer.consumeChainBatch(expectedEvmFp));
    const prefetchedEvmBatch =
      rawPrefetchedEvmBatch &&
      rawPrefetchedEvmBatch.__prequoteFingerprint === expectedEvmFp &&
      (!opts?.snapshotSourceAddress ||
        (connectedEvm && connectedEvm.toLowerCase() === String(opts.snapshotSourceAddress).toLowerCase()))
        ? rawPrefetchedEvmBatch
        : null;
    const batch =
      prefetchedEvmBatch ||
      (await api('/api/tx/prepare-chain-batch', {
        method: 'POST',
        body: JSON.stringify({
          chain,
          assets: chainAssets,
          userAddress: connectedEvm || userAddress,
          solanaDestination: solDest,
          outputAsset,
          bridgePreference,
          protocolFeeBps,
          feeRecipientEvm,
          bundleDefiCctp: hasSolanaSigner || bridgePreference === 'cctp',
          consolidateMultiInputDust: true,
        }),
      }));

    if (batch.dustConsolidation?.consolidated) {
      showToast(
        `${batch.chainName}: consolidated ${safeInt(batch.dustConsolidation.consolidatedTokenCount)} dust tokens into 1 multi-input swap (${safeInt(batch.dustConsolidation.swapPopupsEliminated)} prompt(s) eliminated).`
      );
    }

    if (!batch.calls.length) {
      const skipReason =
        batch.skippedAssets.map((s) => `${s.assetSymbol}: ${sanitizePlainDefiText(s.reason)}`).join(' · ') ||
        'No executable calls';
      await patchJobLeg(jobId, chain, {
        status: 'skipped',
        statusText: skipReason,
      });
      if (isDefiGuided) {
        updateDefiStepperStep('withdraw', { status: 'failed', detail: skipReason }, { active: false, dismissible: true });
      }
      return;
    }

    if (!connectedEvm) {
      await patchJobLeg(jobId, chain, {
        status: 'signing',
        callsBatched: batch.calls.length,
        popupsSaved: batch.savings.popupsSaved,
        statusText: `${batch.calls.length} calls ready in 1 click — connect EVM wallet to sign`,
      });
      if (isDefiGuided) {
        updateDefiStepperStep('withdraw', { status: 'active', detail: 'Connect your EVM wallet to sign withdrawal' }, { dismissible: true });
      }
      openWalletModal('evm');
      return;
    }

    if (connectedEvm.toLowerCase() !== currentScan.walletAddress.toLowerCase()) {
      await patchJobLeg(jobId, chain, {
        status: 'skipped',
        statusText: 'Scanning your connected wallet first…',
      });
      showToast('Connected EVM wallet differs from scanned address. Scanning your wallet now.');
      await runScan({ address: connectedEvm, autoOpen: true });
      return;
    }

    const hasDefiContractExits = chainAssets.some(
      (a) =>
        a.action === 'WITHDRAW_AND_BRIDGE' &&
        a.protocol &&
        !a.protocol.toLowerCase().includes('lido')
    );

    if (executionMode === 'gasless' && !hasDefiContractExits) {
      await executeGaslessIntentChain(chain, jobId, chainAssets, connectedEvm, solDest);
      if (isDefiGuided) {
        updateDefiStepperStep('withdraw', { status: 'done', detail: `Signed instant swap on ${batch.chainName}` });
        updateDefiStepperStep('bridge', { status: 'done', detail: `Relaying to Solana ${outputAsset}` });
        updateDefiStepperStep('confirm', { status: 'active', detail: 'Tracking confirmation on Solana…' }, { dismissible: true });
      }
      return;
    }
    if (executionMode === 'gasless' && hasDefiContractExits) {
      showToast(
        `${batch.chainName}: withdrawing from DeFi protocol directly via wallet batch so funds unlock cleanly.`
      );
    }

    const requiresSolanaClaim = batch.bridgeTrackers.some((t) => t.requiresSolanaClaim);
    const primaryRelay = batch.bridgeTrackers.find((t) => t.provider === 'relay' && t.requestId);
    const primaryProvider = primaryRelay?.provider || batch.bridgeTrackers[0]?.provider || 'eip5792_batch';

    if (isDefiGuided) {
      updateDefiStepperStep('withdraw', {
        status: 'active',
        detail: `Confirm withdrawal on ${batch.chainName} (${batch.calls.length} ${batch.calls.length === 1 ? 'call' : 'calls'})…`,
      });
    }

    // Automatic Gas Unifier: if target chain has $0 gas, automatically refuel from whichever
    // funded EVM chain or connected Solana wallet holds gas before opening the target-chain tx.
    const liveChainMeta = currentScan.chains.find((c) => c.chain === chain);
    const liveNativeBal = safeNum(liveChainMeta?.nativeBalance);
    const liveRpcMode = String(liveChainMeta?.rpcStatus || '').toLowerCase();
    if (
      liveChainMeta &&
      liveRpcMode &&
      liveRpcMode !== 'preset' &&
      liveRpcMode !== 'error' &&
      liveNativeBal <= 0
    ) {
      const sym = liveChainMeta.nativeSymbol || 'gas';
      const autoGas = await ensureChainGasAutomatically({
        targetChain: chain,
        targetChainName: batch.chainName || liveChainMeta.chainName || chain,
        targetSymbol: sym,
        targetAddress: connectedEvm,
        shortfallUsd: 0.45,
        onStatus: (msg) => {
          patchJobLeg(jobId, chain, { status: 'preparing', statusText: msg }).catch(() => {});
          if (isDefiGuided) {
            updateDefiStepperStep('withdraw', { status: 'active', detail: msg });
          }
        },
      });
      if (!autoGas.ok) {
        const noGasMsg =
          autoGas.reason ||
          `${batch.chainName} has 0 ${sym} ($0.00) for gas and no funded wallet/chain found to auto-refuel from.`;
        await patchJobLeg(jobId, chain, {
          status: 'failed',
          statusText: noGasMsg,
        });
        if (isDefiGuided) {
          updateDefiStepperStep('withdraw', { status: 'failed', detail: noGasMsg }, { active: false, dismissible: true });
        }
        showToast(noGasMsg);
        return { userRejected: false, failed: true, zeroGas: true };
      }
    }

    const stage1 = await sendCallsWithFallback({
      chainId: batch.chainId,
      chain,
      chainName: batch.chainName,
      calls: batch.calls,
      jobId,
      primaryProvider,
      expectedFrom: connectedEvm,
      expectedSolanaDestination: solDest,
    });

    if (stage1.failed) {
      const failText = stage1.failedReason || 'Batch reverted onchain';
      await patchJobLeg(jobId, chain, {
        status: 'failed',
        evmTxHash: stage1.submittedHashes[0],
        statusText: failText,
      });
      if (isDefiGuided) {
        updateDefiStepperStep('withdraw', { status: 'failed', detail: failText }, { active: false, dismissible: true });
      }
      showToast(failText);
      return;
    }

    if (stage1.timedOut) {
      await patchJobLeg(jobId, chain, {
        status: 'confirming',
        evmTxHash: stage1.submittedHashes[0],
        statusText: `Still confirming on ${batch.chainName} — check wallet or explorer before retrying.`,
      });
      showToast(`${batch.chainName} batch confirmation timed out — still pending onchain.`);
      return;
    }

    const stage1TxHash = stage1.submittedHashes[stage1.submittedHashes.length - 1];
    const hasDefiExitCall = batch.calls.some(
      (c) =>
        c.stepId === 'aave_withdraw' ||
        c.stepId === 'compound_withdraw' ||
        c.stepId === 'erc4626_redeem' ||
        c.stepId.includes('withdraw') ||
        c.stepId.includes('redeem')
    );
    const hasCctpAfterDefi = batch.calls.some((c) => c.stepId === 'cctp_deposit_for_burn_after_defi');
    const needsAutoStage2Bridge = hasDefiExitCall && !hasCctpAfterDefi && !batch.bridgeTrackers.length;
    const explorerBase = currentScan.chains.find((c) => c.chain === chain)?.explorerUrl || '';
    const stage1TxUrl = safeExplorerTxUrl(explorerBase, stage1TxHash) || undefined;

    if (needsAutoStage2Bridge) {
      // Wait for Stage 1 withdrawal confirmation, then AUTOMATICALLY launch Stage 2 Bridge!
      if (!stage1.usedEip5792 && stage1TxHash) {
        await patchJobLeg(jobId, chain, {
          status: 'confirming',
          evmTxHash: stage1TxHash,
          statusText: `Step 1/2: Confirming protocol withdrawal on ${batch.chainName}…`,
        });
        if (isDefiGuided) {
          updateDefiStepperStep(
            'withdraw',
            {
              status: 'active',
              detail: `Waiting for withdrawal confirmation on ${batch.chainName}…`,
              txUrl: stage1TxUrl,
              txLabel: 'EVM ↗',
            },
            { mode: 'two_stage' }
          );
        }
        const receipt1 = await waitForEvmReceipt(batch.chain, stage1TxHash);
        if (!receipt1?.evmConfirmed || receipt1.evmFailed) {
          const reason1 = receipt1?.evmFailed
            ? 'Step 1 protocol withdrawal failed onchain'
            : 'Step 1 protocol withdrawal did not confirm in time — aborted bridge step';
          await patchJobLeg(jobId, chain, {
            status: 'failed',
            evmTxHash: stage1TxHash,
            statusText: reason1,
          });
          if (isDefiGuided) {
            updateDefiStepperStep('withdraw', { status: 'failed', detail: reason1 }, { active: false, dismissible: true });
          }
          showToast(reason1);
          return;
        }
      }

      if (isDefiGuided) {
        updateDefiStepperStep(
          'withdraw',
          {
            status: 'done',
            detail: `Withdrawn on ${batch.chainName}`,
            txUrl: stage1TxUrl,
            txLabel: 'EVM ↗',
          },
          { mode: 'two_stage' }
        );
        updateDefiStepperStep('bridge', {
          status: 'active',
          detail: `Withdrawal confirmed — auto-preparing bridge to Solana ${outputAsset}…`,
        });
      }

      await patchJobLeg(jobId, chain, {
        status: 'preparing',
        evmTxHash: stage1TxHash,
        statusText: `Step 2/2: Unlocked on ${batch.chainName} — auto-preparing bridge to Solana…`,
      });

      const unlockedAssets = buildUnlockedUnderlyingAssets(chain, chainAssets.filter(isDefiAsset));
      if (unlockedAssets.length > 0) {
        const stage2Batch = await api('/api/tx/prepare-chain-batch', {
          method: 'POST',
          body: JSON.stringify({
            chain,
            assets: unlockedAssets,
            userAddress: connectedEvm,
            solanaDestination: solDest,
            outputAsset,
            bridgePreference,
            protocolFeeBps,
            feeRecipientEvm,
            bundleDefiCctp: false,
          }),
        });

        if (stage2Batch.calls.length > 0) {
          const s2Relay = stage2Batch.bridgeTrackers.find((t) => t.provider === 'relay' && t.requestId);
          const s2Provider = s2Relay?.provider || stage2Batch.bridgeTrackers[0]?.provider || primaryProvider;
          const s2NeedsClaim = stage2Batch.bridgeTrackers.some((t) => t.requiresSolanaClaim);

          if (isDefiGuided) {
            updateDefiStepperStep('bridge', {
              status: 'active',
              detail: `Confirm bridge to Solana ${outputAsset} (${stage2Batch.calls.length} ${stage2Batch.calls.length === 1 ? 'call' : 'calls'})…`,
            });
          }

          const stage2 = await sendCallsWithFallback({
            chainId: stage2Batch.chainId,
            chain,
            chainName: stage2Batch.chainName,
            calls: stage2Batch.calls,
            jobId,
            primaryProvider: s2Provider,
            stepLabelPrefix: 'Step 2/2: ',
            expectedFrom: connectedEvm,
            expectedSolanaDestination: solDest,
          });

          if (stage2.failed) {
            const failMsg = stage2.failedReason || 'Step 2 bridge transaction reverted — unlocked tokens remain safely in your wallet.';
            await patchJobLeg(jobId, chain, {
              status: 'failed',
              evmTxHash: stage2.submittedHashes[0] || stage1TxHash,
              statusText: failMsg,
            });
            if (isDefiGuided) {
              updateDefiStepperStep(
                'bridge',
                { status: 'failed', detail: failMsg },
                { active: false, dismissible: true }
              );
            }
            showToast(failMsg);
            return;
          }

          if (stage2.timedOut) {
            await patchJobLeg(jobId, chain, {
              status: 'confirming',
              evmTxHash: stage2.submittedHashes[0] || stage1TxHash,
              statusText: `Step 2 bridge still confirming on ${batch.chainName}…`,
            });
            return;
          }

          const stage2TxHash = stage2.submittedHashes[stage2.submittedHashes.length - 1];
          const stage2TxUrl = safeExplorerTxUrl(explorerBase, stage2TxHash) || undefined;

          await patchJobLeg(jobId, chain, {
            status: stage2Batch.bridgeTrackers.length ? 'relaying' : 'landed',
            provider: s2Provider,
            evmTxHash: stage2TxHash || stage1TxHash,
            requestId: s2Relay?.requestId,
            requiresSolanaClaim: s2NeedsClaim,
            statusText: `Withdrawn & bridging unlocked funds on ${batch.chainName} → Solana ${outputAsset}…`,
          });
          if (stage2TxHash || stage1TxHash) {
            upsertInflightBridge({
              chain,
              chainName: batch.chainName || chain,
              provider: s2Provider,
              txHash: stage2TxHash || stage1TxHash,
              requestId: s2Relay?.requestId || '',
              jobId: jobId || '',
              solanaDestination: solDest,
              outputAsset,
              amountUsd: safeNum(legSummary?.bridgedUsdc),
              assetCount: chainAssets.length,
              explorerUrl: explorerBase,
              requiresSolanaClaim: s2NeedsClaim,
              status: stage2Batch.bridgeTrackers.length ? 'relaying' : 'landed',
              statusText: `Bridging unlocked funds on ${batch.chainName} → Solana ${outputAsset}…`,
            });
          }

          if (isDefiGuided) {
            updateDefiStepperStep('bridge', {
              status: 'done',
              detail: `Bridge submitted on ${batch.chainName}`,
              txUrl: stage2TxUrl,
              txLabel: 'Bridge Tx ↗',
            });
            updateDefiStepperStep(
              'confirm',
              { status: 'active', detail: `Relaying ${outputAsset} to your Solana wallet…` },
              { dismissible: true }
            );
          }

          showToast(`${batch.chainName}: withdrawal confirmed and bridge to Solana ${outputAsset} submitted automatically!`);
          syncBackgroundJobs();
          return;
        }
      }

      // Graceful fallback if Stage 2 bridge calls weren't available (e.g., unsupported underlying)
      await patchJobLeg(jobId, chain, {
        status: 'landed',
        provider: primaryProvider,
        evmTxHash: stage1TxHash,
        statusText: `Withdrawn from protocol on ${batch.chainName} — unlocked tokens are in your wallet.`,
      });
      if (isDefiGuided) {
        updateDefiStepperStep(
          'bridge',
          { status: 'done', detail: 'Unlocked tokens delivered to your wallet — ready for Solana sweep' },
          { active: false, dismissible: true }
        );
      }
      showToast(`${batch.chainName}: protocol withdrawal confirmed! Refreshing balances…`);
      syncBackgroundJobs();
      setTimeout(() => runScan({ address: connectedEvm, family: 'evm', autoOpen: false }), 2200);
      return;
    }

    // Atomic 1-Click path (Instant swap or Atomic Withdraw + CCTP/Relay)
    await patchJobLeg(jobId, chain, {
      status: batch.bridgeTrackers.length ? 'relaying' : 'landed',
      provider: primaryProvider,
      evmTxHash: stage1TxHash,
      requestId: primaryRelay?.requestId,
      requiresSolanaClaim,
      statusText: batch.bridgeTrackers.length
        ? `Confirmed on ${batch.chainName} · relaying to Solana in background…`
        : `Confirmed on ${batch.chainName}`,
    });
    if (stage1TxHash && (batch.bridgeTrackers.length > 0 || requiresSolanaClaim)) {
      upsertInflightBridge({
        chain,
        chainName: batch.chainName || chain,
        provider: primaryProvider,
        txHash: stage1TxHash,
        requestId: primaryRelay?.requestId || '',
        jobId: jobId || '',
        solanaDestination: solDest,
        outputAsset,
        amountUsd: safeNum(legSummary?.bridgedUsdc),
        assetCount: chainAssets.length,
        explorerUrl: explorerBase,
        requiresSolanaClaim,
        status: 'relaying',
        statusText: `Confirmed on ${batch.chainName} · relaying to Solana…`,
      });
    }

    if (isDefiGuided) {
      updateDefiStepperStep('withdraw', {
        status: 'done',
        detail: `Confirmed on ${batch.chainName}`,
        txUrl: stage1TxUrl,
        txLabel: 'EVM ↗',
      });
      updateDefiStepperStep('bridge', {
        status: 'done',
        detail: batch.bridgeTrackers.length
          ? `Routed atomically to Solana ${outputAsset}`
          : `Settled on ${batch.chainName}`,
      });
      updateDefiStepperStep(
        'confirm',
        {
          status: batch.bridgeTrackers.length ? 'active' : 'done',
          detail: batch.bridgeTrackers.length
            ? `Tracking ${outputAsset} confirmation on Solana…`
            : 'Confirmed onchain',
        },
        { active: Boolean(batch.bridgeTrackers.length), dismissible: true }
      );
    }

    showToast(`${batch.chainName} submitted — Turgalium Background Agent is tracking Solana settlement.`);
    syncBackgroundJobs();
    return { userRejected: false, failed: false };
  } catch (err) {
    const userRejected = isUserRejectedError(err);
    if (jobId) {
      await patchJobLeg(jobId, chain, {
        status: 'failed',
        statusText: err?.message || 'Cancelled or failed',
      });
    }
    if (isDefiGuided) {
      updateDefiStepperStep(
        'withdraw',
        { status: 'failed', detail: err?.message || 'Cancelled or failed' },
        { active: false, dismissible: true }
      );
    }
    showToast(err?.message || 'Execution failed');
    return { userRejected, failed: true, error: err };
  } finally {
    executingChains.delete(chain);
    renderChainQueueList();
  }
}

function buildOneClickFingerprint({ activeChains, solDest, sourceAddress, bridgePreference, selectedIds }) {
  return [
    String(sourceAddress || '').toLowerCase(),
    String(solDest || ''),
    outputAsset,
    String(bridgePreference || 'auto'),
    executionMode,
    Array.from(activeChains || []).sort().join(','),
    Array.from(selectedIds || []).sort().join(','),
  ].join('|');
}

function clearOneClickSweepSummary() {
  pendingBatchSummary = null;
  const card = document.getElementById('oneClickSweepSummaryCard');
  if (card) {
    card.classList.add('hidden');
    card.classList.remove('is-ready', 'is-warn');
    card.innerHTML = '';
  }
}

function estimateRefuelOriginCostUsd(chain) {
  if (chain === 'solana') return 0.001;
  if (chain === 'ethereum') return 1.5;
  if (chain === 'bnb' || chain === 'avalanche') return 0.04;
  return 0.01;
}

function findGasRefuelCandidates(targetChain, targetAddress) {
  const chains = Array.isArray(currentScan?.chains) ? currentScan.chains : [];
  const evmAddr = targetAddress || getConnectedEvmAddress() || '';
  const candidates = [];

  for (const c of chains) {
    if (!c || !c.chain || c.chain === targetChain) continue;
    if (c.family && c.family !== 'evm') continue;
    if (c.rpcStatus === 'error') continue;
    const balanceUsd = safeNum(c.nativeBalance) * safeNum(c.nativePriceUsd);
    const estCost = estimateRefuelOriginCostUsd(c.chain);
    const minRequiredUsd = estCost > 0.25 ? estCost + 0.85 : 0.75;
    if (balanceUsd < minRequiredUsd) continue;
    candidates.push({
      ...c,
      balanceUsd,
      estCost,
      isSolana: false,
      userAddress: evmAddr,
    });
  }

  // Include connected Solana wallet as a first-class equal candidate (often cheapest + highest gas!)
  const solAddr = getConnectedSolanaAddress();
  const solBal = safeNum(solanaBalances?.solBalance);
  const solPrice = safeNum(solanaBalances?.solPriceUsd) || 150;
  const solBalanceUsd = solBal * solPrice;
  if (solAddr && solBal >= 0.01 && solBalanceUsd >= 0.85) {
    candidates.push({
      chain: 'solana',
      chainName: 'Solana',
      nativeSymbol: 'SOL',
      nativeBalance: solBal,
      nativePriceUsd: solPrice,
      balanceUsd: solBalanceUsd,
      estCost: 0.001,
      isSolana: true,
      userAddress: solAddr,
    });
  }

  // Pick up to 5 candidates: top low-cost chains by balance + highest-balance chains overall (so cheap L1 also competes live)
  const lowCost = candidates
    .filter((c) => c.estCost <= 0.25)
    .sort((a, b) => b.balanceUsd - a.balanceUsd || a.estCost - b.estCost);
  const byBal = [...candidates].sort((a, b) => b.balanceUsd - a.balanceUsd || a.estCost - b.estCost);
  const picked = [];
  const seen = new Set();
  for (const item of [...lowCost.slice(0, 3), ...byBal]) {
    if (picked.length >= 5) break;
    if (seen.has(item.chain)) continue;
    seen.add(item.chain);
    picked.push(item);
  }
  return picked;
}

function findBestGasRefuelSourceChain(targetChain) {
  return findGasRefuelCandidates(targetChain)[0] || null;
}

async function waitForGasArrivalOnChain(targetChain, targetAddress, maxWaitMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    try {
      const status = await api(
        `/api/gas/native-balance?chain=${encodeURIComponent(targetChain)}&address=${encodeURIComponent(targetAddress)}`
      );
      if (status && safeNum(status.nativeBalanceUi) > 0) {
        const cm = currentScan?.chains?.find((c) => c.chain === targetChain);
        if (cm) {
          cm.nativeBalance = safeNum(status.nativeBalanceUi);
        }
        return true;
      }
    } catch {
      // Transient RPC poll error — retry until deadline
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return false;
}

async function ensureChainGasAutomatically({
  targetChain,
  targetChainName,
  targetSymbol,
  targetAddress,
  shortfallUsd = 0.4,
  onStatus,
}) {
  try {
    const candidates = findGasRefuelCandidates(targetChain, targetAddress);
    if (!candidates.length) {
      return {
        ok: false,
        reason: `No funded chain or Solana wallet (>= $0.75 gas) found to auto-refuel ${targetChainName || targetChain}.`,
      };
    }
    const amountUsd = Number(Math.min(5, Math.max(0.55, safeNum(shortfallUsd) + 0.35)).toFixed(2));
    if (onStatus) {
      onStatus(
        candidates.length > 1
          ? `Auto-Gas Unifier: comparing ${candidates.length} funded chains for highest gas at lowest cost…`
          : `Auto-Gas Unifier: refueling ~$${amountUsd.toFixed(2)} ${targetSymbol || 'gas'} from ${candidates[0].chainName || candidates[0].chain}…`
      );
    }

    // Live parallel cost auction across all top funded chains (highest gas at lowest total cost)
    const auction = await api('/api/gas/refuel-best-quote', {
      method: 'POST',
      body: JSON.stringify({
        candidates: candidates.map((c) => ({
          fromChain: c.chain,
          userAddress: c.isSolana ? c.userAddress : targetAddress,
          balanceUsd: Number(c.balanceUsd.toFixed(2)),
        })),
        toChain: targetChain,
        recipientAddress: targetAddress,
        amountUsd,
      }),
    });

    const quote = auction?.winner;
    if (!quote) {
      return { ok: false, reason: 'Could not select an optimal cross-chain gas refuel route.' };
    }
    const isSolSource = quote.fromChain === 'solana';
    const sourceLabel = quote.fromChainName || quote.fromChain;
    const matchedSource = candidates.find((c) => c.chain === quote.fromChain) || candidates[0];

    if (isSolSource && quote?.solanaTransaction?.serializedTransactionBase64) {
      if (onStatus) {
        onStatus(`Confirm ~$${amountUsd.toFixed(2)} SOL gas drop (${sourceLabel} → ${targetChainName})…`);
      }
      const refuelMaxLamports =
        quote.amountInWei && /^\d+$/.test(String(quote.amountInWei))
          ? BigInt(quote.amountInWei) * 2n + 5_000_000n
          : undefined;
      await signAndSendSolanaVersionedTx(quote.solanaTransaction.serializedTransactionBase64, {
        expectedFeePayer: matchedSource.userAddress || quote.solanaTransaction.feePayer,
        flow: 'relay_gas_refuel',
        maxLamports: refuelMaxLamports,
      });
      if (solanaBalances && typeof solanaBalances.solBalance === 'number') {
        solanaBalances.solBalance = Math.max(0, solanaBalances.solBalance - safeNum(quote.amountInUi));
      }
    } else if (quote?.transaction?.to) {
      if (onStatus) {
        onStatus(`Confirm ~$${amountUsd.toFixed(2)} gas drop (${sourceLabel} → ${targetChainName})…`);
      }
      const tx = quote.transaction;
      const sendRes = await sendCallsWithFallback({
        chainId: quote.fromChainId,
        chain: quote.fromChain,
        chainName: quote.fromChainName,
        calls: [
          {
            to: tx.to,
            data: tx.data || '0x',
            value: tx.value || '0x0',
            gas: tx.gas || undefined,
            stepId: 'auto_gas_unifier',
            label: tx.label || `Refuel ${quote.toChainName} gas`,
          },
        ],
        primaryProvider: 'relay',
        expectedFrom: targetAddress,
      });
      if (sendRes?.failed) {
        return { ok: false, reason: sendRes.failedReason || 'Auto-Gas Unifier transaction failed.' };
      }
      const srcMeta = currentScan?.chains?.find((c) => c.chain === quote.fromChain);
      if (srcMeta) {
        srcMeta.nativeBalance = Math.max(0, safeNum(srcMeta.nativeBalance) - safeNum(quote.amountInUi));
      }
    } else {
      return { ok: false, reason: 'Could not build unified cross-chain gas refuel transaction.' };
    }

    showToast(
      `${auction.selectionReason || `Auto-Gas Unifier sent ${quote.estimatedOutFormatted} from ${sourceLabel}`} → ${targetChainName} (~${quote.estimatedSeconds}s).`,
      6000
    );
    if (onStatus) {
      onStatus(`Waiting for ${quote.estimatedOutFormatted} to land on ${targetChainName}…`);
    }
    const arrived = await waitForGasArrivalOnChain(targetChain, targetAddress, 15_000);
    if (!arrived) {
      return {
        ok: false,
        reason: `Gas drop (${quote.estimatedOutFormatted}) is still settling on ${targetChainName}. Click again in a few seconds once it lands.`,
      };
    }
    return { ok: true, refueled: true, source: matchedSource, quote, selectionReason: auction.selectionReason };
  } catch (err) {
    return {
      ok: false,
      reason: err?.message || `Auto-Gas Unifier failed for ${targetChainName || targetChain}.`,
    };
  }
}

async function executeOneClickGasRefuel(fromChain, toChain, triggerBtn) {
  const connectedEvm = getConnectedEvmAddress();
  if (!connectedEvm) {
    showToast('Connect your EVM wallet first to refuel gas.');
    openWalletModal('evm');
    return;
  }
  const origText = triggerBtn?.textContent || '';
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Building 1-Click Refuel…';
  }
  try {
    const isSolSource = fromChain === 'solana';
    const solAddr = isSolSource ? getConnectedSolanaAddress() : null;
    if (isSolSource && !solAddr) {
      throw new Error('Connect your Solana wallet to refuel EVM gas from SOL.');
    }
    const quote = await api('/api/gas/refuel-quote', {
      method: 'POST',
      body: JSON.stringify({
        fromChain,
        toChain,
        userAddress: isSolSource ? solAddr : connectedEvm,
        recipientAddress: connectedEvm,
        amountUsd: 1.0,
      }),
    });
    if (isSolSource && quote?.solanaTransaction?.serializedTransactionBase64) {
      if (triggerBtn) triggerBtn.textContent = 'Confirm SOL gas drop in Solana wallet…';
      const refuelMaxLamports =
        quote.amountInWei && /^\d+$/.test(String(quote.amountInWei))
          ? BigInt(quote.amountInWei) * 2n + 5_000_000n
          : undefined;
      await signAndSendSolanaVersionedTx(quote.solanaTransaction.serializedTransactionBase64, {
        expectedFeePayer: solAddr,
        flow: 'relay_gas_refuel',
        maxLamports: refuelMaxLamports,
      });
    } else {
      const tx = quote?.transaction;
      if (!tx?.to || !tx?.chainId) {
        throw new Error('Could not build gas refuel transaction.');
      }
      if (triggerBtn) triggerBtn.textContent = `Confirm in Wallet (${quote.fromChainName})…`;
      const sendRes = await sendCallsWithFallback({
        chainId: tx.chainId,
        chain: tx.chain,
        chainName: quote.fromChainName,
        calls: [
          {
            to: tx.to,
            data: tx.data || '0x',
            value: tx.value || '0x0',
            gas: tx.gas || undefined,
            stepId: 'gas_refuel',
            label: tx.label || `Refuel ${quote.toChainName} gas`,
          },
        ],
        primaryProvider: 'relay',
        expectedFrom: connectedEvm,
      });
      if (sendRes?.failed) {
        throw new Error(sendRes.failedReason || 'Gas refuel transaction failed.');
      }
    }
    showToast(
      `Gas refuel sent: ${quote.estimatedOutFormatted} arriving on ${quote.toChainName} in ~${quote.estimatedSeconds}s. Refreshing balances…`
    );
    clearOneClickSweepSummary();
    await waitForGasArrivalOnChain(toChain, connectedEvm, 10_000);
    if (connectedEvm) {
      runScan({ address: connectedEvm, refresh: true, autoOpen: true }).catch(() => {});
    }
  } catch (err) {
    showToast(err?.message || 'Gas refuel failed.');
  } finally {
    if (triggerBtn) {
      triggerBtn.disabled = false;
      triggerBtn.textContent = origText;
    }
  }
}

function renderOneClickSweepSummary() {
  const card = document.getElementById('oneClickSweepSummaryCard');
  if (!card) return;
  if (!pendingBatchSummary || !pendingBatchSummary.batch) {
    clearOneClickSweepSummary();
    return;
  }

  const { batch, activeChains, outputAsset: snapOut } = pendingBatchSummary;
  const items = Array.isArray(batch.items) ? batch.items : [];
  const failedItems = items.filter((it) => it && it.ok === false);
  const readyCount = safeInt(batch.readyCount);
  const totalCount = Math.max(readyCount + safeInt(batch.failedCount), safeInt(batch.count));
  const totalNetUsd = safeNum(batch.totalNetUsd);
  const totalGasUsd = safeNum(batch.totalGasUsd);
  const totalSignatures = Math.max(1, safeInt(batch.totalSignatures || activeChains.length));
  const durationMs = Math.max(0, Math.round(safeNum(batch.durationMs)));

  const chainsCovered = Array.from(
    new Set(
      items.filter((it) => it && it.ok !== false && it.chain).map((it) => it.chain)
    )
  );
  const displayChains = chainsCovered.length ? chainsCovered : activeChains;

  // Detect zero-gas chains from live RPC chainGasStatus OR live scan nativeBalance === 0
  const batchZeroGas = Array.isArray(batch.zeroGasChains) ? batch.zeroGasChains : [];
  const gasStatusMap = batch.chainGasStatus && typeof batch.chainGasStatus === 'object' ? batch.chainGasStatus : {};
  const zeroGasSet = new Set(batchZeroGas);
  for (const ch of displayChains) {
    const sc = currentScan?.chains?.find((c) => c.chain === ch);
    if (
      sc &&
      sc.rpcStatus &&
      sc.rpcStatus !== 'preset' &&
      sc.rpcStatus !== 'error' &&
      safeNum(sc.nativeBalance) <= 0
    ) {
      zeroGasSet.add(ch);
    }
  }
  const zeroGasChains = displayChains.filter((ch) => zeroGasSet.has(ch));
  const fundedChains = displayChains.filter((ch) => !zeroGasSet.has(ch));
  const hasZeroGas = zeroGasChains.length > 0 && executionMode !== 'gasless';
  const primaryZeroGasChain = zeroGasChains[0] || null;
  const primaryZeroGasInfo = primaryZeroGasChain
    ? gasStatusMap[primaryZeroGasChain] || currentScan?.chains?.find((c) => c.chain === primaryZeroGasChain)
    : null;
  const refuelSource = primaryZeroGasChain ? findBestGasRefuelSourceChain(primaryZeroGasChain) : null;
  const canAutoUnifyGas = hasZeroGas && Boolean(refuelSource);

  const hasFailures = failedItems.length > 0 || (hasZeroGas && !canAutoUnifyGas);
  const canProceed =
    (!hasZeroGas || canAutoUnifyGas || fundedChains.length > 0) &&
    (readyCount > 0 || (items.length === 0 && displayChains.length > 0));

  card.classList.remove('hidden');
  card.classList.toggle('is-ready', !hasFailures && canProceed);
  card.classList.toggle('is-warn', hasFailures || !canProceed);

  const chainChipsHtml = displayChains
    .slice(0, 8)
    .map((ch) => {
      const logo = getChainLogoPath(ch);
      const darkCls = needsDarkLogoBacking(ch) ? ' logo-dark-backing' : '';
      const noGasCls = zeroGasSet.has(ch) ? ' is-no-gas' : '';
      const noGasTag = zeroGasSet.has(ch) ? ' · No Gas' : '';
      return `<span class="one-click-chain-chip${noGasCls}"><img src="${escapeHtml(logo)}" width="13" height="13" alt="" class="chain-logo-xs${darkCls}" />${escapeHtml(ch)}${escapeHtml(noGasTag)}</span>`;
    })
    .join('');

  const zeroGasHtml = hasZeroGas
    ? (() => {
        const names = zeroGasChains
          .map((ch) => {
            const st = gasStatusMap[ch] || currentScan?.chains?.find((c) => c.chain === ch);
            const sym = st?.nativeSymbol || 'gas';
            const bal = safeNum(st?.nativeBalanceUi ?? st?.nativeBalance ?? 0).toFixed(4);
            return `${st?.chainName || ch} (${bal} ${sym})`;
          })
          .join(', ');
        const targetSym = primaryZeroGasInfo?.nativeSymbol || 'gas';
        const targetName = primaryZeroGasInfo?.chainName || primaryZeroGasChain;
        const refuelBtnHtml = refuelSource
          ? `<button type="button" class="btn-outline-sm" id="oneClickRefuelGasBtn">Refuel $1 ${escapeHtml(targetSym)} from ${escapeHtml(refuelSource.chainName || refuelSource.chain)} Now</button>`
          : '';
        const skipBtnHtml =
          fundedChains.length > 0
            ? `<button type="button" class="btn-outline-sm" id="oneClickSkipZeroGasBtn">Skip ${escapeHtml(zeroGasChains.length === 1 ? targetName : `${zeroGasChains.length} Zero-Gas`)} &amp; Sweep Funded (${fundedChains.length})</button>`
            : '';
        return `
          <div class="one-click-gas-rescue" id="oneClickGasRescueBox">
            <div class="one-click-gas-rescue-text">
              <strong>${
                canAutoUnifyGas
                  ? `Auto-Gas Unifier ready for ${escapeHtml(names)}.`
                  : `Not enough gas on ${escapeHtml(names)}.`
              }</strong>
              <span>${
                canAutoUnifyGas
                  ? `Confirming below will automatically pull ~$0.75 ${escapeHtml(targetSym)} from ${escapeHtml(refuelSource.chainName || refuelSource.chain)} (1–4s) right before signing.`
                  : `Deposit ~$0.50 ${escapeHtml(targetSym)} or connect a funded wallet/chain to auto-unify gas.`
              }</span>
            </div>
            ${
              refuelBtnHtml || skipBtnHtml
                ? `<div class="one-click-gas-rescue-actions">${refuelBtnHtml}${skipBtnHtml}</div>`
                : ''
            }
          </div>`;
      })()
    : '';

  const warnHtml =
    failedItems.length > 0
      ? `<div class="one-click-warn-box">${escapeHtml(
          `${failedItems.length} asset(s) skipped (${failedItems
            .slice(0, 3)
            .map((f) => `${f.symbol || f.assetId}: ${f.error || 'unavailable'}`)
            .join(' · ')}). ${
            canProceed
              ? `Remaining ${readyCount} ready asset(s) can still sweep cleanly.`
              : 'Adjust selection or retry.'
          }`
        )}</div>`
      : '';

  const badgeText = batch.fallbackSummary
    ? `${displayChains.length} ${displayChains.length === 1 ? 'chain' : 'chains'} ready`
    : `${readyCount}/${totalCount} ready${durationMs > 0 ? ` · ${durationMs}ms` : ''}`;

  const confirmLabel = canAutoUnifyGas
    ? `Auto-Unify Gas & Confirm Sweep (${displayChains.length} ${displayChains.length === 1 ? 'Chain' : 'Chains'})`
    : hasZeroGas
    ? `Sweep ${fundedChains.length} Funded ${fundedChains.length === 1 ? 'Chain' : 'Chains'} Only`
    : `Confirm & Sign Sweep (${totalSignatures} ${totalSignatures === 1 ? 'sig' : 'sigs'})`;

  card.innerHTML = `
    <div class="one-click-summary-head">
      <span class="one-click-summary-title">${uiIcon(canProceed && !hasZeroGas ? 'check-circle' : 'alert-triangle', 14)}<span>Pre-Sign Sweep Summary</span></span>
      <span class="one-click-summary-badge mono">${escapeHtml(badgeText)}</span>
    </div>
    <div class="one-click-summary-grid">
      <div class="one-click-metric">
        <span class="one-click-metric-label">Arriving on Solana (${escapeHtml(snapOut || outputAsset)})</span>
        <strong class="one-click-metric-val mono is-emerald">${escapeHtml(fmtUsd(totalNetUsd))}</strong>
      </div>
      <div class="one-click-metric">
        <span class="one-click-metric-label">Turgalium Fee</span>
        <strong class="one-click-metric-val mono">0% ($0.00)</strong>
      </div>
      <div class="one-click-metric">
        <span class="one-click-metric-label">Signatures</span>
        <strong class="one-click-metric-val mono">${totalSignatures} ${totalSignatures === 1 ? 'sig' : 'sigs'} · ${displayChains.length} ${displayChains.length === 1 ? 'chain' : 'chains'}</strong>
      </div>
      <div class="one-click-metric">
        <span class="one-click-metric-label">Est. Network Gas</span>
        <strong class="one-click-metric-val mono">~${escapeHtml(fmtUsd(totalGasUsd))}</strong>
      </div>
    </div>
    ${chainChipsHtml ? `<div class="one-click-chains-row">${chainChipsHtml}</div>` : ''}
    ${zeroGasHtml}
    ${warnHtml}
    <div class="one-click-summary-actions">
      ${
        canProceed
          ? `<button type="button" class="btn-pill-dark one-click-confirm-btn" id="confirmOneClickSweepBtn">${escapeHtml(confirmLabel)}</button>`
          : ''
      }
      <button type="button" class="btn-outline-sm one-click-cancel-btn" id="cancelOneClickSweepBtn">Cancel</button>
    </div>
  `;

  document.getElementById('oneClickRefuelGasBtn')?.addEventListener('click', (ev) => {
    if (!refuelSource || !primaryZeroGasChain) return;
    executeOneClickGasRefuel(refuelSource.chain, primaryZeroGasChain, ev.currentTarget);
  });

  const runFilteredFundedSweep = () => {
    const snap = pendingBatchSummary;
    if (!snap) return;
    if (hasZeroGas && fundedChains.length > 0) {
      const fundedSet = new Set(fundedChains);
      const filteredSnap = {
        ...snap,
        activeChains: snap.activeChains.filter((ch) => fundedSet.has(ch)),
      };
      runPreparedSweepQueue(filteredSnap);
      return;
    }
    runPreparedSweepQueue(snap);
  };

  const runAllWithAutoGas = () => {
    const snap = pendingBatchSummary;
    if (!snap) return;
    if (hasZeroGas && !canAutoUnifyGas && fundedChains.length > 0) {
      const fundedSet = new Set(fundedChains);
      runPreparedSweepQueue({
        ...snap,
        activeChains: snap.activeChains.filter((ch) => fundedSet.has(ch)),
      });
      return;
    }
    runPreparedSweepQueue(snap);
  };

  document.getElementById('oneClickSkipZeroGasBtn')?.addEventListener('click', runFilteredFundedSweep);
  document.getElementById('confirmOneClickSweepBtn')?.addEventListener('click', runAllWithAutoGas);
  document.getElementById('cancelOneClickSweepBtn')?.addEventListener('click', () => {
    clearOneClickSweepSummary();
    updateWalletButtons();
  });
}

async function executeSelectedLiveQueue() {
  if (!currentScan || !currentPlan) return;
  if (isSweepQueueRunning || isPreparingOneClickBatch) {
    showToast(isPreparingOneClickBatch ? 'Preparing your 1-Click Sweep batch…' : 'A sweep queue is already running.');
    return;
  }
  const activeChains = currentPlan.legs.map((l) => l.chain);
  if (!activeChains.length) {
    const flashCandidate = findPrimaryFlashUnwindCandidate();
    if (flashCandidate) {
      await executeAaveFlashUnwind({
        chain: flashCandidate.chain,
        poolAddress: flashCandidate.poolAddress,
        protocolFamily: flashCandidate.protocolFamily,
        protocolName: flashCandidate.protocolName,
        triggerBtn: document.getElementById('runLiveQueueBtn'),
      });
      return;
    }
    showToast('Select at least one asset to sweep.');
    return;
  }

  const srcSession = getActiveSourceWallet();
  const connectedSrc = srcSession?.address || null;
  if (!connectedSrc) {
    openWalletModal('evm');
    return;
  }

  const solDest = requireVerifiedSolanaDestination('sweep to Solana');
  if (!solDest) return;

  const snapshotBridgePreference = getActiveBridgePreference();
  const snapshotProtocolFeeBps = getActiveProtocolFeeBps();
  const snapshotFeeRecipientEvm = getActiveFeeRecipientEvm();
  const snapshotOutputAsset = outputAsset;
  const effectiveScan = buildEffectiveScanForPlan();
  const snapshotChainAssetsMap = new Map();
  const allSelectedAssets = [];

  for (const ch of activeChains) {
    const assetsForChain = (effectiveScan?.assets || []).filter(
      (a) =>
        a.chain === ch &&
        selectedAssetIds.has(a.id) &&
        a.action !== 'SKIP_HONEYPOT' &&
        a.action !== 'SKIP_UNPRICED'
    );
    snapshotChainAssetsMap.set(ch, assetsForChain);
    for (const a of assetsForChain) allSelectedAssets.push(a);
  }

  const fp = buildOneClickFingerprint({
    activeChains,
    solDest,
    sourceAddress: connectedSrc,
    bridgePreference: snapshotBridgePreference,
    selectedIds: selectedAssetIds,
  });

  // If pre-sign summary is already prepared & matches, confirm immediately on second CTA click
  if (pendingBatchSummary && pendingBatchSummary.fingerprint === fp) {
    await runPreparedSweepQueue(pendingBatchSummary);
    return;
  }

  isPreparingOneClickBatch = true;
  updateWalletButtons();

  try {
    let batchRes = null;
    try {
      batchRes = await api('/api/tx/prepare-batch', {
        method: 'POST',
        body: JSON.stringify({
          assets: allSelectedAssets.slice(0, 12),
          userAddress: connectedSrc,
          solanaDestination: solDest,
          outputAsset: snapshotOutputAsset,
          bridgePreference: snapshotBridgePreference,
          hasSolanaUsdcAta: solanaBalances ? Boolean(solanaBalances.hasUsdcAta) : undefined,
          includePreflight: true,
        }),
      });
    } catch {
      // Graceful fallback summary derived from live plan if prepare-batch is unavailable
      const fin = getEffectivePlanFinancials();
      batchRes = {
        fallbackSummary: true,
        preparedAt: new Date().toISOString(),
        durationMs: 0,
        count: allSelectedAssets.length,
        readyCount: allSelectedAssets.length,
        failedCount: 0,
        totalNetUsd: fin.effectiveNetUsdc,
        totalGasUsd: safeNum(currentPlan?.totals?.totalGasUsd),
        totalProtocolFeeUsd: 0,
        totalSignatures: activeChains.length,
        items: [],
      };
    }

    pendingBatchSummary = {
      fingerprint: fp,
      batch: batchRes,
      activeChains,
      solDest,
      sourceAddress: connectedSrc,
      outputAsset: snapshotOutputAsset,
      bridgePreference: snapshotBridgePreference,
      protocolFeeBps: snapshotProtocolFeeBps,
      feeRecipientEvm: snapshotFeeRecipientEvm,
      snapshotChainAssetsMap,
      preparedAt: Date.now(),
    };
    renderOneClickSweepSummary();
    document.getElementById('oneClickSweepSummaryCard')?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  } catch (err) {
    showToast(err?.message || 'Failed to prepare 1-Click Sweep batch.');
  } finally {
    isPreparingOneClickBatch = false;
    updateWalletButtons();
  }
}

async function runPreparedSweepQueue(summary) {
  if (!currentScan || !currentPlan || !summary) return;
  if (isSweepQueueRunning) {
    showToast('A sweep queue is already running.');
    return;
  }

  const {
    batch,
    activeChains: rawChains,
    solDest: snapshotSolDest,
    sourceAddress: snapshotSourceAddress,
    outputAsset: snapshotOutputAsset,
    bridgePreference: snapshotBridgePreference,
    protocolFeeBps: snapshotProtocolFeeBps,
    feeRecipientEvm: snapshotFeeRecipientEvm,
    snapshotChainAssetsMap,
  } = summary;

  // Gracefully exclude individual assets that failed inside prepare-batch while keeping ready assets
  const failedAssetIds = new Set(
    (Array.isArray(batch?.items) ? batch.items : [])
      .filter((it) => it && it.ok === false && it.assetId)
      .map((it) => it.assetId)
  );
  const filteredChainAssetsMap = new Map();
  const activeChains = [];
  for (const ch of rawChains) {
    const rawList = snapshotChainAssetsMap.get(ch) || [];
    const usable =
      failedAssetIds.size > 0 ? rawList.filter((a) => !failedAssetIds.has(a.id)) : rawList;
    if (usable.length > 0) {
      filteredChainAssetsMap.set(ch, usable);
      activeChains.push(ch);
    }
  }
  if (!activeChains.length) {
    showToast('No ready assets left to sweep. Adjust selection and try again.');
    return;
  }

  clearOneClickSweepSummary();
  isSweepQueueRunning = true;
  updateWalletButtons();
  let prequoter = null;
  try {
    const legsToRun = currentPlan.legs.filter((l) => activeChains.includes(l.chain));
    const job = await createSweepJob({
      sourceWallet: snapshotSourceAddress,
      solanaDestination: snapshotSolDest,
      outputAsset: snapshotOutputAsset,
      bridgePreference: snapshotBridgePreference,
      protocolFeeBps: snapshotProtocolFeeBps,
      feeRecipientEvm: snapshotFeeRecipientEvm,
      legs: legsToRun.map((l) => ({
        chain: l.chain,
        chainName: l.chainName,
        assetCount: safeInt(l.defiExits) + safeInt(l.swaps) + safeInt(l.burns),
        estimatedNetUsd: l.bridgedUsdc,
        estimatedFeeUsd: l.feeUsdc,
      })),
    });
    activeJobId = job.jobId;
    backgroundJobs.unshift(job);
    saveLocalSweepJobs();
    renderBackgroundAgentUI();

    // Parallel chain pre-quoting (bounded concurrency <= 3) using upfront immutable snapshot + fingerprint
    if (activeChains.length > 1 && executionMode !== 'gasless') {
      const snapshotHasSolanaSigner = Boolean(getConnectedSolanaAddress());
      const snapshotScanFamily =
        currentScan.family && currentScan.family !== 'mixed' ? currentScan.family : activeFamily;
      prequoter = createChainBatchPrequoter(
        activeChains,
        async (chain) => {
          const chainAssets = filteredChainAssetsMap.get(chain) || [];
          if (!chainAssets.length) return null;
          const legFamily = chainAssets[0]?.family || snapshotScanFamily;
          if (legFamily !== 'evm') {
            const legSession = getConnectedFamilyWallet(legFamily);
            const effectiveNonEvmAddr =
              (legFamily === 'cosmos' && legSession?.addressesByChain?.[chain]) ||
              legSession?.address ||
              chainAssets[0]?.sourceWallet ||
              snapshotSourceAddress;
            const res = await api('/api/tx/prepare-chain-batch', {
              method: 'POST',
              body: JSON.stringify({
                chain,
                assets: chainAssets,
                userAddress: effectiveNonEvmAddr,
                solanaDestination: snapshotSolDest,
                outputAsset: snapshotOutputAsset,
                bridgePreference: snapshotBridgePreference,
                protocolFeeBps: snapshotProtocolFeeBps,
                addressesByChain: legSession?.addressesByChain || undefined,
              }),
            });
            if (res && typeof res === 'object') {
              res.__prequoteFingerprint = buildPrequoteFingerprint({
                chain,
                chainAssets,
                outputAsset: snapshotOutputAsset,
                solanaDestination: snapshotSolDest,
                bridgePreference: snapshotBridgePreference,
                protocolFeeBps: snapshotProtocolFeeBps,
                feeRecipientEvm: '',
                sourceAddress: effectiveNonEvmAddr,
              });
            }
            return res;
          }
          const res = await api('/api/tx/prepare-chain-batch', {
            method: 'POST',
            body: JSON.stringify({
              chain,
              assets: chainAssets,
              userAddress: snapshotSourceAddress,
              solanaDestination: snapshotSolDest,
              outputAsset: snapshotOutputAsset,
              bridgePreference: snapshotBridgePreference,
              protocolFeeBps: snapshotProtocolFeeBps,
              feeRecipientEvm: snapshotFeeRecipientEvm,
              bundleDefiCctp: snapshotHasSolanaSigner || snapshotBridgePreference === 'cctp',
              consolidateMultiInputDust: true,
            }),
          });
          if (res && typeof res === 'object') {
            res.__prequoteFingerprint = buildPrequoteFingerprint({
              chain,
              chainAssets,
              outputAsset: snapshotOutputAsset,
              solanaDestination: snapshotSolDest,
              bridgePreference: snapshotBridgePreference,
              protocolFeeBps: snapshotProtocolFeeBps,
              feeRecipientEvm: snapshotFeeRecipientEvm,
              sourceAddress: snapshotSourceAddress,
            });
          }
          return res;
        },
        { maxConcurrency: 3, maxQuoteAgeMs: 45_000 }
      );
    }

    let queueCompletedChains = 0;
    let queueAborted = false;
    for (const chain of activeChains) {
      const stepRes = await executeChainBatchLive(chain, job.jobId, {
        prequoter,
        snapshotSourceAddress,
      });
      if (stepRes?.userRejected) {
        queueAborted = true;
        prequoter?.cancel();
        showToast('Wallet signature rejected — aborted remaining chains in sweep queue.');
        break;
      }
      if (!stepRes?.failed) {
        queueCompletedChains += 1;
      }
    }
    if (!queueAborted && queueCompletedChains > 0) {
      pollInflightBridgesFinality({ manual: false });
      refreshSolanaBalance({ refresh: true });
      window.dispatchEvent(
        new CustomEvent('turgalium:solana-mutated', {
          detail: { address: snapshotSolDest, reason: 'sweep_submitted', ts: Date.now() },
        })
      );
    }
    if (!queueAborted && queueCompletedChains > 0 && !shownReceiptJobIds.has(job.jobId)) {
      const latestJob = backgroundJobs.find((j) => j.jobId === job.jobId) || job;
      const allLegsDone =
        Array.isArray(latestJob?.legs) &&
        latestJob.legs.length > 0 &&
        latestJob.legs.every((l) => l.status === 'landed' || l.status === 'attested');
      if (allLegsDone) {
        shownReceiptJobIds.add(job.jobId);
        openReceiptModal(latestJob);
      }
    }
  } catch (err) {
    showToast(err?.message || 'Failed to start sweep queue.');
  } finally {
    prequoter?.cancel();
    isSweepQueueRunning = false;
    updateWalletButtons();
  }
}

function renderBurnView() {
  const rows = currentPlan.burnManifest;
  const countEl = document.getElementById('burnManifestCount');
  if (countEl) countEl.textContent = `${rows.length} token(s)`;
  const body = document.getElementById('burnTableBody');
  if (!body) return;
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:28px; color:var(--ink-3);">No zero-liquidity or honeypot tokens detected in this wallet.</td></tr>`;
    return;
  }
  body.innerHTML = rows
    .map(
      (b) => `
      <tr>
        <td>
          <div class="asset-title">${escapeHtml(b.symbol)}</div>
          <div class="asset-sub mono">${escapeHtml(shortAddr(b.tokenAddress))}</div>
        </td>
        <td class="mono"><span class="inline-logo-row"><img src="${escapeHtml(getChainLogoPath(b.chain))}" alt="" class="chain-logo-xs" /><span>${escapeHtml(b.chain)}</span></span></td>
        <td class="mono">${escapeHtml(b.amount)}</td>
        <td>${b.status === 'BURN_READY' ? `<span class="action-tag tag-burn">Burn 0x…dEaD</span>` : `<span class="action-tag tag-skip">Honeypot Skipped</span>`}</td>
        <td class="muted-xs">${escapeHtml(b.reason)}</td>
      </tr>
    `
    )
    .join('');
}

function renderActiveContract() {
  if (!contractData) return;
  const list = Array.isArray(contractData.contracts) ? contractData.contracts : [];
  const chosen =
    list.find((c) => c.id === activeContractId) || {
      id: 'router',
      filename: 'contracts/TurgaliumRouter.sol',
      source: contractData.source || '',
    };
  const src = chosen.source || '';
  document.getElementById('contractCodeHost').textContent = src;
  const fileEl = document.getElementById('contractFileLabel');
  if (fileEl) fileEl.textContent = chosen.filename;
  const lines = src.split('\n').length;
  const feePct = ((contractData.protocolFeeBps ?? 0) / 100).toFixed(1);
  document.getElementById('contractStats').textContent =
    `Solidity ${contractData.solidityVersion} · ${lines} lines · ${feePct}% Fee (MIT) · Domain ${contractData.solanaCctpDomain} → Solana`;
  document.querySelectorAll('.contract-tab').forEach((btn) => {
    const isMatch = btn.dataset.contractId === activeContractId;
    btn.classList.toggle('active', isMatch);
    btn.setAttribute('aria-selected', String(isMatch));
  });
}

async function loadContract() {
  try {
    contractData = await api('/api/contract');
    renderActiveContract();
  } catch (err) {
    document.getElementById('contractCodeHost').textContent = err.message;
  }
}

// =====================================================================
// UNIFIED DUAL-ECOSYSTEM WALLET MODAL (Official Brand SVGs)
// =====================================================================
let activeWalletModalTab = 'evm';
let walletModalError = null;
let walletModalErrorAction = null;
let walletModalConnecting = null;
let walletWcPromptOpen = false;
const walletDrafts = new Map();
let modalOpener = null;

// Only disable our own page chrome. A provider may open its own UI while
// a wallet connection is in progress.
function setOverlayVisible(backdrop, visible) {
  if (!visible && backdrop.classList.contains('hidden')) return;
  if (visible) modalOpener = document.activeElement;
  backdrop.classList.toggle('hidden', !visible);
  document.querySelectorAll('.skip-to-content, #siteShell, #appShell, #bgAgentDock, #mobileStickySweepBar, #inflightSitePill')
    .forEach((element) => { element.inert = visible; });
  if (visible) {
    backdrop.querySelector('.wallet-modal-close').focus({ preventScroll: true });
  } else {
    modalOpener?.focus({ preventScroll: true });
    modalOpener = null;
  }
}

function closeWalletModal() {
  walletModalError = null;
  walletModalErrorAction = null;
  walletModalConnecting = null;
  walletWcPromptOpen = false;
  walletDrafts.clear();
  setOverlayVisible(document.getElementById('walletModalBackdrop'), false);
}

function buildSolanaAccountChangedHandler() {
  return (nextAddr, meta) => {
    const solInput = document.getElementById('solanaDestInput');
    const currentVal = solInput?.value?.trim() || '';
    const prevAddr = meta?.previousAddress || null;
    const followsConnectedWallet = !currentVal || (prevAddr && currentVal === prevAddr);

    if (followsConnectedWallet) {
      if (nextAddr) {
        if (solInput) solInput.value = nextAddr;
        manualDestConfirmedAddress = null;
        const chk = document.getElementById('manualDestConfirmChk');
        if (chk) chk.checked = false;
        syncDestinationUiState();
      } else {
        clearSolanaDestinationUi();
      }
      updateWalletButtons();
      recomputePlan();
      refreshSolanaBalance();
    } else {
      // Never clobber a manually edited #solanaDestInput on wallet accountChanged/disconnect
      syncDestinationUiState();
      updateWalletButtons();
      dispatchTurgaliumBalanceUpdated();
      showToast(
        nextAddr
          ? `${meta?.walletName || 'Solana wallet'} switched to ${shortAddr(nextAddr)} — kept your manual destination (${shortAddr(currentVal)}).`
          : `${meta?.walletName || 'Solana wallet'} disconnected — kept your manual destination (${shortAddr(currentVal)}).`
      );
    }
  };
}

async function handleEvmConnected({ address, walletName, capabilities, solana }) {
  if (solana?.address) {
    const solInput = document.getElementById('solanaDestInput');
    if (solInput && !solInput.value.trim()) {
      solInput.value = solana.address;
      manualDestConfirmedAddress = null;
      const confirmChk = document.getElementById('manualDestConfirmChk');
      if (confirmChk) confirmChk.checked = false;
      syncDestinationUiState();
    }
  }
  closeWalletModal();
  updateWalletButtons();
  const batchNote = capabilities?.anySupported
    ? '1-Click EIP-5792 Batch armed'
    : 'Sequential signing ready';
  if (solana?.address) {
    showToast(
      `Connected ${walletName} (EVM + Solana): ${shortAddr(address)} → ${shortAddr(solana.address)}`
    );
    await runScan({ address, autoOpen: true });
    return;
  }
  showToast(
    isProMode()
      ? `Connected ${walletName} (${shortAddr(address)}) · ${batchNote}`
      : `Connected ${walletName} (${shortAddr(address)})`
  );
  await runScan({ address, autoOpen: true });
}

function resetEvmScanState() {
  scanSeq++;
  planSeq++;
  setScanBusy(false);
  dismissAgentHandoff();
  document.getElementById('appEvmInput').value = '';
  document.getElementById('heroWalletInput').value = '';
  currentScan = null;
  currentPlan = null;
  selectedAssetIds.clear();
  batchRescuedDustIds.clear();
  lastDustPlan = null;
  latestPreSignProof = null;
  defiStepperState = null;
  activeStepHookStatus = null;
  workspacePrewarmer.clearAll();
  clearClientHydrateSnapshots();
  revokeAutoSignSession();
  clearOneClickSweepSummary();
  renderDefiGuidedStepper();
  renderStepHooksStrip();
  renderEmptyScanState();
}

function getWalletBrandBadge(name, iconUrl, rdns = '') {
  const localLogo = getWalletLogoPath(name, rdns);
  const src = safeWalletIconUrl(iconUrl, localLogo);
  const isDark = needsDarkLogoBacking(name) || needsDarkLogoBacking(localLogo);
  return `<span class="wallet-logo-tile${isDark ? ' is-dark' : ''}"><img src="${escapeHtml(src)}" data-fallback-logo="${escapeHtml(localLogo)}" alt="" class="wallet-logo-img" /></span>`;
}

function renderWalletModalContent() {
  const titleEl = document.getElementById('walletModalTitle');
  const subEl = document.getElementById('walletModalSub');
  const listEl = document.getElementById('walletModalList');
  const footEl = document.getElementById('walletModalFoot');
  const evmDot = document.getElementById('walletTabEvmDot');
  const solDot = document.getElementById('walletTabSolDot');
  if (!listEl) return;

  const srcSession = getActiveSourceWallet();
  const srcAddr = srcSession?.address || null;
  const solAddr = getConnectedSolanaAddress();
  evmDot?.classList.toggle('hidden', !srcAddr);
  solDot?.classList.toggle('hidden', !solAddr);

  const meta = familyMetas[activeFamily];
  const famShort = meta?.shortLabel || (activeFamily === 'evm' ? 'EVM' : activeFamily.toUpperCase());
  const evmTabBtn = document.getElementById('walletTabEvm');
  if (evmTabBtn) {
    evmTabBtn.innerHTML = `${escapeHtml(famShort)} Source <span class="wallet-tab-dot ${srcAddr ? '' : 'hidden'}" id="walletTabEvmDot"></span>`;
  }

  document.querySelectorAll('.wallet-tab').forEach((t) => {
    const isMatch = t.dataset.walletTab === activeWalletModalTab;
    t.classList.toggle('active', isMatch);
    t.setAttribute('aria-selected', String(isMatch));
    t.tabIndex = isMatch ? 0 : -1;
  });

  const isEvm = activeWalletModalTab === 'evm';
  const isSourceEvm = isEvm && activeFamily === 'evm';
  const activeAddr = isEvm ? srcAddr : solAddr;
  const activeName = isEvm ? srcSession?.walletName : getConnectedSolanaWalletName();
  const cfg = getWalletConnectorConfig();
  const effectiveWcId = getEffectiveWalletConnectProjectId();

  titleEl.textContent = activeAddr ? 'Manage wallet' : 'Connect wallet';
  subEl.textContent = isProMode() && isEvm && !isSourceEvm ? meta?.signingMechanism || '' : '';

  const rows = [];
  if (walletModalError) {
    const safeErrActionUrl = walletModalErrorAction?.url ? safeHttpUrl(walletModalErrorAction.url) : null;
    const actionLink = safeErrActionUrl
      ? ` <a class="explorer-link" href="${escapeHtml(safeErrActionUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(walletModalErrorAction.label || 'Install wallet ↗')}</a>`
      : '';
    rows.push(`<div class="wallet-modal-error" role="alert">${escapeHtml(walletModalError)}${actionLink}</div>`);
  }

  if (isEvm && !isSourceEvm) {
    const detectedFam = listAvailableFamilyWallets(activeFamily);
    if (detectedFam.length) {
      rows.push(`<div class="wallet-section-label">Installed ${escapeHtml(famShort)} wallets</div>`);
      for (const w of detectedFam) {
        const isBusy = walletModalConnecting === `fam:${w.id}`;
        rows.push(`
          <button type="button" class="wallet-option-row" data-pick-family-wallet="${escapeHtml(w.id)}" data-wallet-installed="true" data-wallet-name="${escapeHtml(w.name)}" ${walletModalConnecting ? 'disabled' : ''}>
            <div class="wallet-option-left">
              ${getWalletBrandBadge(w.name, w.icon)}
              <div>
                <div class="wallet-option-name">${escapeHtml(w.name)}</div>
                <div class="wallet-option-meta mono">Detected · ${escapeHtml(w.standard)}</div>
              </div>
            </div>
            <span class="mono wallet-option-action">${isBusy ? 'Connecting…' : activeName === w.name && activeAddr ? 'Connected' : 'Connect →'}</span>
          </button>
        `);
      }
    }
    if (activeFamily === 'cosmos') {
      // Show uninstalled Cosmos wallet rows clearly without silently falling back to wallets[0]
      const detectedIds = new Set(detectedFam.map((w) => w.id));
      const cosmosChoices = [
        {
          id: 'keplr',
          name: 'Keplr',
          logo: '/logos/keplr.svg',
          installUrl: 'https://www.keplr.app',
          sub: 'Cosmos Hub · Osmosis · Noble · Celestia · Injective · Neutron',
        },
        {
          id: 'leap',
          name: 'Leap Wallet',
          logo: '/logos/leap.svg',
          installUrl: 'https://www.leapwallet.io',
          sub: 'All 6 Cosmos / IBC chains',
        },
        {
          id: 'cosmostation',
          name: 'Cosmostation',
          logo: '/logos/cosmostation.svg',
          installUrl: 'https://www.cosmostation.io/wallet',
          sub: 'Cosmostation browser extension',
        },
        {
          id: 'okx-cosmos',
          name: 'OKX Wallet (Cosmos)',
          logo: '/logos/okx.svg',
          installUrl: 'https://www.okx.com/web3',
          sub: 'OKX multi-chain Cosmos provider',
        },
      ].filter((cw) => !detectedIds.has(cw.id));
      if (cosmosChoices.length) {
        rows.push(
          `<div class="wallet-section-label">${detectedFam.length ? 'Other Cosmos wallets (not detected)' : 'Install or unlock a Cosmos wallet'}</div>`
        );
        for (const cw of cosmosChoices) {
          const isBusy = walletModalConnecting === `fam:${cw.id}`;
          const safeCwInstall = safeHttpUrl(cw.installUrl) || '';
          rows.push(`
            <button type="button" class="wallet-option-row" data-pick-family-wallet="${escapeHtml(cw.id)}" data-wallet-installed="false" data-wallet-name="${escapeHtml(cw.name)}" data-install-url="${escapeHtml(safeCwInstall)}" ${walletModalConnecting ? 'disabled' : ''}>
              <div class="wallet-option-left">
                ${getWalletBrandBadge(cw.name, cw.logo)}
                <div>
                  <div class="wallet-option-name">${escapeHtml(cw.name)}</div>
                  <div class="wallet-option-meta pro-only">${escapeHtml(cw.sub)}</div>
                </div>
              </div>
              <span class="wallet-option-action">${isBusy ? 'Checking…' : 'Check wallet'}</span>
            </button>
          `);
        }
      }
    }
    if (meta?.wallets?.length) {
      rows.push(`<div class="wallet-section-label">Supported ${escapeHtml(famShort)} wallets</div>`);
      rows.push(
        `<div class="wallet-install-strip">${meta.wallets
          .map((w) => {
            const safeWUrl = safeHttpUrl(w.installUrl);
            if (!safeWUrl) return '';
            const safeWLogo = safeWalletIconUrl(w.logo, getWalletLogoPath(w.name));
            return `<a class="wallet-install-chip" href="${escHtml(safeWUrl)}" target="_blank" rel="noopener noreferrer"><img src="${escHtml(safeWLogo)}" alt="" class="chain-logo-xs" />${escHtml(w.name)} ↗</a>`;
          })
          .join('')}</div>`
      );
    }
    rows.push(`
      <div class="wallet-section-label">Or inspect any ${escapeHtml(famShort)} address</div>
      <form class="wallet-manual-form" id="modalFamilyManualForm">
        <input type="text" id="modalFamilyAddrInput" class="field-input mono" value="" placeholder="${escapeHtml(meta?.addressHint || '')}" aria-label="${escapeHtml(famShort)} source address" />
        <button type="submit" class="btn-outline-dark">Scan</button>
      </form>
    `);
  } else if (isEvm) {
    const detected = listAvailableEvmWallets();
    const currentSolDestVal = document.getElementById('solanaDestInput')?.value.trim() || '';
    const canAutoDualVm = !solAddr && !currentSolDestVal;
    if (detected.length) {
      rows.push(`<div class="wallet-section-label">Installed in browser</div>`);
      for (const w of detected) {
        const isBusy = walletModalConnecting === `evm:${w.id}`;
        const matchedSol = findMatchingSolanaWalletForEvm(w);
        const isDualVmReady = Boolean(matchedSol && canAutoDualVm);
        const metaText = isDualVmReady
          ? isProMode()
            ? `1-Click EVM + Solana · ${w.standard}`
            : '1-Click EVM + Solana'
          : matchedSol
          ? isProMode()
            ? `EVM + Solana · ${w.standard}`
            : 'Installed · EVM + Solana'
          : isProMode()
          ? `Detected · ${w.standard}`
          : 'Installed';
        rows.push(`
          <button type="button" class="wallet-option-row" data-pick-evm="${escapeHtml(w.id)}" data-dual-vm="${matchedSol ? 'true' : 'false'}" ${walletModalConnecting ? 'disabled' : ''}>
            <div class="wallet-option-left">
              ${getWalletBrandBadge(w.name, w.icon, w.rdns)}
              <div>
                <div class="wallet-option-name">${escapeHtml(w.name)}</div>
                <div class="wallet-option-meta mono">${escapeHtml(metaText)}</div>
              </div>
            </div>
            <span class="mono wallet-option-action">${isBusy ? 'Connecting…' : activeName === w.name && activeAddr ? 'Connected' : isDualVmReady ? 'Connect Both →' : 'Connect →'}</span>
          </button>
        `);
      }
    }

    rows.push(`<div class="wallet-section-label">Universal &amp; Mobile</div>`);
    if (!detected.length && isMobileBrowser()) {
      const mobileLinks = getMobileEvmDeepLinks();
      for (const link of mobileLinks) {
        const safeUrl = safeHttpUrl(link?.deepLinkUrl);
        if (!safeUrl) continue;
        rows.push(`
          <a class="wallet-option-row" href="${escapeHtml(safeUrl)}" rel="noopener noreferrer" data-mobile-deeplink="${escapeHtml(link.walletKey)}">
            <div class="wallet-option-left">
              ${getWalletBrandBadge(link.name, link.logo)}
              <div>
                <div class="wallet-option-name">${escapeHtml(link.name)}</div>
                <div class="wallet-option-meta mono">${escapeHtml(link.subtitle)}</div>
              </div>
            </div>
            <span class="mono wallet-option-action">Open ↗</span>
          </a>
        `);
      }
    }
    if (cfg.coinbaseSmartWalletEnabled) {
      const isBusy = walletModalConnecting === 'coinbase';
      rows.push(`
        <button type="button" class="wallet-option-row" data-pick-coinbase="true" ${walletModalConnecting ? 'disabled' : ''}>
          <div class="wallet-option-left">
            ${getWalletBrandBadge('Coinbase Smart Wallet', null)}
            <div>
              <div class="wallet-option-name">Coinbase Smart Wallet</div>
              <div class="wallet-option-meta mono">${isProMode() ? 'Passkey / Popup · Native EIP-5792' : 'Passkey or popup'}</div>
            </div>
          </div>
          <span class="mono wallet-option-action">${isBusy ? 'Opening…' : activeName === 'Coinbase Wallet' && activeAddr ? 'Connected' : 'Connect →'}</span>
        </button>
      `);
    }

    const wcBusy = walletModalConnecting === 'wc';
    rows.push(`
      <button type="button" class="wallet-option-row" data-pick-wc="true" ${walletModalConnecting ? 'disabled' : ''}>
        <div class="wallet-option-left">
          ${getWalletBrandBadge('WalletConnect', null)}
          <div>
            <div class="wallet-option-name">WalletConnect</div>
            <div class="wallet-option-meta mono">${
              effectiveWcId
                ? 'Scan a QR code'
                : 'Requires a Reown project ID'
            }</div>
          </div>
        </div>
        <span class="mono wallet-option-action">${wcBusy ? 'Opening QR…' : effectiveWcId ? 'QR →' : 'Set ID →'}</span>
      </button>
    `);

    if (walletWcPromptOpen) {
      rows.push(`
        <form class="wallet-wc-inline-form" id="modalWcProjectForm">
          <div class="muted-xs" style="margin-bottom:6px;">
            Get a free Project ID at <a href="https://cloud.reown.com" target="_blank" rel="noopener noreferrer" class="explorer-link">cloud.reown.com ↗</a> (saved locally in your browser).
          </div>
          <div class="wallet-manual-form">
            <input type="text" id="modalWcProjectIdInput" class="field-input mono" value="${escapeHtml(effectiveWcId || '')}" placeholder="Paste 32-char Reown Project ID" aria-label="WalletConnect Project ID" />
            <button type="submit" class="btn-pill-dark btn-sm">Launch QR</button>
          </div>
        </form>
      `);
    }

    if (!detected.length) {
      rows.push(`
        <details class="wallet-downloads">
          <summary>Install a browser wallet</summary>
          <div class="wallet-install-strip">
            <a class="wallet-install-chip" href="https://rabby.io" target="_blank" rel="noopener noreferrer"><img src="/logos/rabby.svg" alt="" class="chain-logo-xs" />Rabby ↗</a>
            <a class="wallet-install-chip" href="https://metamask.io" target="_blank" rel="noopener noreferrer"><img src="/logos/metamask.svg" alt="" class="chain-logo-xs" />MetaMask ↗</a>
            <a class="wallet-install-chip" href="https://phantom.app" target="_blank" rel="noopener noreferrer"><img src="/logos/phantom.svg" alt="" class="chain-logo-xs" />Phantom ↗</a>
          </div>
        </details>
      `);
    }
  } else {
    const solWallets = listAvailableSolanaWallets();
    if (solWallets.length) {
      rows.push(`<div class="wallet-section-label">Installed in browser</div>`);
      for (const w of solWallets) {
        const isBusy = walletModalConnecting === `sol:${w.id}`;
        rows.push(`
          <button type="button" class="wallet-option-row" data-pick-sol="${escapeHtml(w.id)}" ${walletModalConnecting ? 'disabled' : ''}>
            <div class="wallet-option-left">
              ${getWalletBrandBadge(w.name, w.icon)}
              <div>
                <div class="wallet-option-name">${escapeHtml(w.name)}</div>
                <div class="wallet-option-meta mono">Detected · ${escapeHtml(w.standard)}</div>
              </div>
            </div>
            <span class="mono wallet-option-action">${isBusy ? 'Connecting…' : activeName === w.name && activeAddr ? 'Connected' : 'Connect →'}</span>
          </button>
        `);
      }
    } else if (isMobileBrowser()) {
      const mobileLinks = getMobileSolanaDeepLinks();
      rows.push(`<div class="wallet-section-label">Open in Mobile Wallet</div>`);
      for (const dl of mobileLinks) {
        const safeDlUrl = safeHttpUrl(dl.deepLinkUrl);
        if (!safeDlUrl) continue;
        rows.push(`
          <a class="wallet-option-row" href="${escapeHtml(safeDlUrl)}" rel="noopener noreferrer" data-mobile-deeplink="${escapeHtml(dl.walletKey)}">
            <div class="wallet-option-left">
              ${getWalletBrandBadge(dl.name, dl.logo)}
              <div>
                <div class="wallet-option-name">${escapeHtml(dl.name)}</div>
                <div class="wallet-option-meta mono">${escapeHtml(dl.subtitle)}</div>
              </div>
            </div>
            <span class="mono wallet-option-action">Open ↗</span>
          </a>
        `);
      }
    } else {
      rows.push(`
        <details class="wallet-downloads">
          <summary>Install a browser wallet</summary>
          <div class="wallet-install-strip">
            <a class="wallet-install-chip" href="https://phantom.app" target="_blank" rel="noopener noreferrer"><img src="/logos/phantom.svg" alt="" class="chain-logo-xs" />Phantom ↗</a>
            <a class="wallet-install-chip" href="https://backpack.app" target="_blank" rel="noopener noreferrer"><img src="/logos/backpack.svg" alt="" class="chain-logo-xs" />Backpack ↗</a>
            <a class="wallet-install-chip" href="https://solflare.com" target="_blank" rel="noopener noreferrer"><img src="/logos/solflare.svg" alt="" class="chain-logo-xs" />Solflare ↗</a>
          </div>
        </details>
      `);
    }

    const currentDest = document.getElementById('solanaDestInput')?.value.trim() || '';
    rows.push(`
      <div class="wallet-section-label">Or paste Solana destination</div>
      <form class="wallet-manual-form" id="modalSolanaManualForm">
        <input type="text" id="modalSolanaInput" class="field-input mono" value="${escapeHtml(currentDest)}" placeholder="Paste any Solana address" aria-label="Solana destination address" />
        <button type="submit" class="btn-outline-dark">Use</button>
      </form>
    `);
  }

  if (activeAddr) {
    rows.push(`
      <button type="button" class="wallet-disconnect-btn" id="walletModalDisconnectBtn">
        Disconnect ${escapeHtml(activeName || (isEvm ? 'EVM' : 'Solana'))} (${escapeHtml(shortAddr(activeAddr))})
      </button>
    `);
  }

  const editedField = listEl.contains(document.activeElement) ? document.activeElement : null;
  listEl.innerHTML = rows.join('');
  for (const field of listEl.querySelectorAll('input[id]')) {
    if (walletDrafts.has(field.id)) field.value = walletDrafts.get(field.id);
    if (field.id === editedField?.id) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(editedField.selectionStart, editedField.selectionEnd);
    }
  }
  listEl.querySelectorAll('img[data-fallback-logo]').forEach((img) => {
    img.addEventListener(
      'error',
      () => {
        const fb = img.dataset.fallbackLogo;
        if (fb && img.getAttribute('src') !== fb) img.setAttribute('src', fb);
      },
      { once: true }
    );
  });
  if (isSourceEvm) {
    footEl.textContent = isProMode() ? 'Supports EIP-6963 discovery and EIP-5792 batching.' : '';
  } else if (isEvm) {
    const familyFooters = {
      cosmos: 'Supports Keplr, Leap, Cosmostation, and OKX Cosmos extensions across 6 IBC chains.',
      sui: 'Supports Sui Wallet Standard (Slush, Phantom Sui) or read-only Sui address inspection.',
      aptos: 'Supports Petra and Phantom Aptos extensions or read-only Aptos address inspection.',
      ton: 'Supports TonConnect 2 wallets (Tonkeeper) or read-only TON address inspection.',
      tron: 'Supports TronLink extension or read-only Tron address inspection.',
      btc: 'Supports UniSat, Xverse (payment address), and Phantom Bitcoin wallets.',
    };
    footEl.textContent = !isProMode() ? '' :
      familyFooters[activeFamily] ||
      meta?.signingMechanism ||
      `Supports native ${famShort} browser extensions or address inspection.`;
  } else {
    footEl.textContent = '';
  }

  const evmCallbacks = {
    onAccountsChanged: (next) => {
      workspacePrewarmer.clearAll();
      clearClientHydrateSnapshots();
      revokeAutoSignSession();
      updateWalletButtons();
      if (next) {
        runScan({ address: next, autoOpen: true });
      } else if (activeFamily === 'evm') {
        resetEvmScanState();
      } else {
        renderStepHooksStrip();
      }
    },
    onChainChanged: () => {
      updateWalletButtons();
      renderStepHooksStrip();
    },
  };

  listEl.querySelectorAll('[data-pick-evm]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const walletId = btn.dataset.pickEvm;
      const isDualVm = btn.dataset.dualVm === 'true';
      const solDestEmpty = !(document.getElementById('solanaDestInput')?.value.trim() || '');
      const shouldAutoDualVm = isDualVm && solDestEmpty && !getConnectedSolanaAddress();
      walletModalError = null;
      walletModalConnecting = `evm:${walletId}`;
      renderWalletModalContent();
      try {
        const res = shouldAutoDualVm
          ? await connectDualVmWallet({
              walletId,
              autoConnectSolana: true,
              skipSolanaIfConnected: true,
              ...evmCallbacks,
              onSolanaAccountChanged: buildSolanaAccountChangedHandler(),
            })
          : await connectEvmWallet({ walletId, ...evmCallbacks });
        await handleEvmConnected(res);
      } catch (err) {
        walletModalConnecting = null;
        walletModalError = err?.message || 'Wallet connection cancelled.';
        renderWalletModalContent();
        showToast(walletModalError);
      }
    });
  });

  const coinbaseBtn = listEl.querySelector('[data-pick-coinbase]');
  if (coinbaseBtn) {
    const warmCoinbase = () => preloadWalletSdks();
    coinbaseBtn.addEventListener('pointerenter', warmCoinbase, { once: true });
    coinbaseBtn.addEventListener('focus', warmCoinbase, { once: true });
    coinbaseBtn.addEventListener('click', async () => {
      const connectPromise = connectCoinbaseSmartWallet(evmCallbacks);
      walletModalError = null;
      walletModalConnecting = 'coinbase';
      renderWalletModalContent();
      try {
        const res = await connectPromise;
        await handleEvmConnected(res);
      } catch (err) {
        walletModalConnecting = null;
        walletModalError = err?.message || 'Coinbase Smart Wallet connection cancelled.';
        renderWalletModalContent();
        showToast(walletModalError);
      }
    });
  }

  listEl.querySelector('[data-pick-wc]')?.addEventListener('click', async () => {
    if (!getEffectiveWalletConnectProjectId()) {
      walletModalError = null;
      walletWcPromptOpen = !walletWcPromptOpen;
      renderWalletModalContent();
      document.getElementById('modalWcProjectIdInput')?.focus();
      return;
    }
    walletModalError = null;
    walletModalConnecting = 'wc';
    renderWalletModalContent();
    try {
      const res = await connectWalletConnect(evmCallbacks);
      await handleEvmConnected(res);
    } catch (err) {
      walletModalConnecting = null;
      walletModalError = err?.message || 'WalletConnect session cancelled.';
      renderWalletModalContent();
      showToast(walletModalError);
    }
  });

  document.getElementById('modalWcProjectForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const projectId = document.getElementById('modalWcProjectIdInput')?.value.trim();
    if (!projectId) {
      walletModalError = 'Paste a valid Reown / WalletConnect Project ID from cloud.reown.com.';
      renderWalletModalContent();
      return;
    }
    setSavedWalletConnectProjectId(projectId);
    walletModalError = null;
    walletWcPromptOpen = false;
    walletModalConnecting = 'wc';
    renderWalletModalContent();
    try {
      const res = await connectWalletConnect({ ...evmCallbacks, projectId });
      await handleEvmConnected(res);
    } catch (err) {
      walletModalConnecting = null;
      walletModalError = err?.message || 'WalletConnect failed — verify your Project ID.';
      walletWcPromptOpen = true;
      renderWalletModalContent();
      showToast(walletModalError);
    }
  });

  listEl.querySelectorAll('[data-pick-sol]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const walletId = btn.dataset.pickSol;
      walletModalError = null;
      walletModalErrorAction = null;
      walletModalConnecting = `sol:${walletId}`;
      renderWalletModalContent();
      try {
        const { address, walletName } = await connectSolanaWallet({
          walletId,
          onAccountChanged: buildSolanaAccountChangedHandler(),
        });
        document.getElementById('solanaDestInput').value = address;
        manualDestConfirmedAddress = null;
        const confirmChk = document.getElementById('manualDestConfirmChk');
        if (confirmChk) confirmChk.checked = false;
        syncDestinationUiState();
        closeWalletModal();
        updateWalletButtons();
        showToast(`Connected ${walletName}: ${shortAddr(address)}`);
        await Promise.all([recomputePlan(), refreshSolanaBalance()]);
      } catch (err) {
        walletModalConnecting = null;
        walletModalError = err?.message || 'Solana wallet connection cancelled.';
        walletModalErrorAction = null;
        renderWalletModalContent();
        showToast(walletModalError);
      }
    });
  });

  document.getElementById('modalSolanaManualForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const addr = document.getElementById('modalSolanaInput')?.value.trim();
    if (!addr) return;
    if (!isValidSolanaBase58(addr)) {
      walletModalError = 'Enter a valid Solana address.';
      walletModalErrorAction = null;
      renderWalletModalContent();
      const field = document.getElementById('modalSolanaInput');
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return;
    }
    document.getElementById('solanaDestInput').value = addr;
    manualDestConfirmedAddress = addr;
    const chk = document.getElementById('manualDestConfirmChk');
    if (chk) chk.checked = true;
    syncDestinationUiState();
    closeWalletModal();
    showToast(`Destination confirmed: ${shortAddr(addr)}`);
    await Promise.all([recomputePlan(), refreshSolanaBalance()]);
  });

  document.getElementById('walletModalDisconnectBtn')?.addEventListener('click', () => {
    if (isEvm) {
      disconnectFamilyWallet(activeFamily);
      resetEvmScanState();
    } else {
      const prevSol = getConnectedSolanaAddress();
      const curVal = document.getElementById('solanaDestInput')?.value?.trim() || '';
      const followsConnectedWallet = !curVal || (prevSol && curVal === prevSol);
      if (followsConnectedWallet) {
        clearSolanaDestinationUi();
      }
      disconnectSolanaWallet();
      workspacePrewarmer.clearAll();
      clearClientHydrateSnapshots();
      revokeAutoSignSession();
      renderStepHooksStrip();
      if (followsConnectedWallet) {
        recomputePlan();
      } else {
        syncDestinationUiState();
      }
      dispatchTurgaliumBalanceUpdated();
    }
    updateWalletButtons();
    renderWalletModalContent();
    showToast(isEvm ? `Disconnected ${famShort} wallet.` : 'Disconnected Solana wallet and cleared destination.');
  });

  listEl.querySelectorAll('[data-pick-family-wallet]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const walletId = btn.dataset.pickFamilyWallet;
      const isInstalledAttr = btn.dataset.walletInstalled;
      const displayName = btn.dataset.walletName || walletId;
      const installUrl = btn.dataset.installUrl || null;
      const targetFamily = activeFamily;

      walletModalError = null;
      walletModalErrorAction = null;

      if (isInstalledAttr === 'false') {
        refreshInstalledWallets();
        const nowDetected = listAvailableFamilyWallets(targetFamily).some((w) => w.id === walletId);
        if (!nowDetected) {
          walletModalError = `${displayName} is unavailable. Install it or unlock it and allow access to this site, then retry.`;
          walletModalErrorAction = installUrl ? { label: `Install ${displayName} ↗`, url: installUrl } : null;
          renderWalletModalContent();
          showToast(walletModalError);
          return;
        }
      }

      walletModalConnecting = `fam:${walletId}`;
      renderWalletModalContent();
      try {
        const res = await connectFamilyWallet(targetFamily, {
          walletId,
          onAccountChanged: (next, meta) => {
            updateWalletButtons();
            const modalEl = document.getElementById('walletModalBackdrop');
            if (modalEl && !modalEl.classList.contains('hidden')) {
              renderWalletModalContent();
            }
            if (!next || !next.address) {
              const reasonMsg =
                meta?.message ||
                `${meta?.walletName || targetFamily.toUpperCase()} wallet disconnected.`;
              showToast(reasonMsg);
              if (activeFamily === targetFamily) {
                currentScan = null;
                currentPlan = null;
                selectedAssetIds.clear();
                batchRescuedDustIds.clear();
                lastDustPlan = null;
                renderEmptyScanState();
              }
              return;
            }
            const nextMultiAddrs =
              targetFamily === 'cosmos' && next.addressesByChain
                ? Array.from(new Set(Object.values(next.addressesByChain).filter(Boolean)))
                : [];
            const nextChainNote =
              nextMultiAddrs.length > 1 ? ` · ${nextMultiAddrs.length} Cosmos chains` : '';
            showToast(
              `Switched ${next.walletName || targetFamily.toUpperCase()} account (${shortAddr(next.address)})${nextChainNote}`
            );
            if (activeFamily === targetFamily) {
              const nextScanAddr = getScanAddressForSession(targetFamily, next.session || next);
              if (nextScanAddr) {
                runScan({ address: nextScanAddr, family: targetFamily, autoOpen: false });
              }
            }
          },
          onNetworkChanged: () => {
            updateWalletButtons();
          },
        });
        closeWalletModal();
        updateWalletButtons();
        const multiAddrs =
          targetFamily === 'cosmos' && res.addressesByChain
            ? Array.from(new Set(Object.values(res.addressesByChain).filter(Boolean)))
            : [];
        const totalCosmos = 6;
        const chainCountNote =
          targetFamily === 'cosmos' && res.failedChains?.length
            ? ` · ${multiAddrs.length}/${totalCosmos} Cosmos chains`
            : multiAddrs.length > 1
            ? ` · ${multiAddrs.length} Cosmos chains`
            : '';
        showToast(`Connected ${res.walletName} (${shortAddr(res.address)})${chainCountNote}`);
        await runScan({
          address: getScanAddressForSession(targetFamily, res),
          family: targetFamily,
          autoOpen: true,
        });
      } catch (err) {
        walletModalConnecting = null;
        walletModalError = err?.message || 'Wallet connection cancelled.';
        walletModalErrorAction = err?.installUrl
          ? { label: `Install ${err.walletName || displayName} ↗`, url: err.installUrl }
          : null;
        renderWalletModalContent();
        showToast(walletModalError);
      }
    });
  });

  document.getElementById('modalFamilyManualForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const addr = document.getElementById('modalFamilyAddrInput')?.value.trim();
    if (!addr) return;
    closeWalletModal();
    await runScan({ address: addr, family: activeFamily, autoOpen: true });
  });
}

function openWalletModal(kind = 'evm') {
  refreshInstalledWallets();
  ensureFamiliesLoaded();
  walletModalError = null;
  walletModalErrorAction = null;
  walletModalConnecting = null;
  walletWcPromptOpen = false;
  activeWalletModalTab = kind;
  renderWalletModalContent();
  setOverlayVisible(document.getElementById('walletModalBackdrop'), true);
}

function wireIntroFilm() {
  const dialog = document.getElementById('introDialog');
  const video = dialog.querySelector('video');
  const error = document.getElementById('introError');
  document.getElementById('introBtn').addEventListener('click', () => {
    dialog.showModal();
    heroScene?.setPaused(true);
    error.hidden = true;
    if (!video.src || video.error) video.src = '/art/turgalium-intro.mp4?v=3';
    video.currentTime = 0;
    // Leave the native controls available if the browser defers playback.
    video.play().catch(() => {});
  });
  video.addEventListener('error', () => { error.hidden = false; });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    video.pause();
    heroScene?.setPaused(false);
  });
}

function wireTabStrip(strip) {
  // Only soften an edge if more options lie beyond it. Keep the selected
  // label out of the fade, including after a deep link or a mode change.
  function updateEdges() {
    strip.classList.toggle('more-before', strip.scrollLeft > 1);
    strip.classList.toggle('more-after', strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1);
  }
  function reveal(tab) {
    if (tab && strip.clientWidth && strip.scrollWidth > strip.clientWidth) {
      const bounds = strip.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      if (item.left < bounds.left + 24) strip.scrollLeft += item.left - bounds.left - 24;
      else if (item.right > bounds.right - 24) strip.scrollLeft += item.right - bounds.right + 24;
    }
    updateEdges();
  }
  const showSelected = () => reveal(strip.querySelector('[aria-selected="true"]'));
  strip.addEventListener('scroll', updateEdges, { passive: true });
  strip.addEventListener('focusin', (event) => {
    // Moving a tab between pointerdown and pointerup can cancel its click.
    // Pointer selection is revealed below when aria-selected changes.
    if (event.target.matches(':focus-visible')) reveal(event.target.closest('[role="tab"]'));
  });
  new MutationObserver(showSelected).observe(strip, {
    attributes: true, subtree: true, attributeFilter: ['aria-selected'],
  });
  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(showSelected);
    observer.observe(strip);
    for (const tab of strip.children) observer.observe(tab);
  } else {
    window.addEventListener('resize', showSelected);
  }
  showSelected();
}

function wireEvents() {
  wireIntroFilm();
  document.querySelector('.skip-to-content').addEventListener('click', (event) => {
    event.preventDefault();
    document.querySelector(event.currentTarget.hash).focus();
  });
  document.querySelectorAll('.app-tabs, .family-bar').forEach(wireTabStrip);
  for (const group of document.querySelectorAll('.app-tabs, .family-bar, .wallet-modal-tabs')) {
    group.addEventListener('keydown', (event) => {
      if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const tabs = [...group.querySelectorAll('[role="tab"]')].filter((tab) => !tab.disabled && tab.getClientRects().length);
      const index = tabs.indexOf(event.target);
      if (index < 0) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
      tabs[next].focus();
      // A network change discards the current scan. Let the user confirm
      // with Enter or Space after using the arrows to inspect the choices.
      if (group.id !== 'familyBar') tabs[next].click();
    });
  }
  for (const overlay of document.querySelectorAll('.wallet-modal-backdrop')) {
    overlay.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const items = [...overlay.querySelectorAll('button, input, a[href], summary, select')]
        .filter((item) => !item.disabled && item.tabIndex >= 0 && item.getClientRects().length);
      const first = items[0];
      const last = items.at(-1);
      if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    });
  }
  const menu = document.getElementById('siteMenuBtn');
  const links = document.getElementById('siteLinks');
  function setMenuOpen(open) {
    menu.setAttribute('aria-expanded', String(open));
    links.classList.toggle('is-open', open);
  }
  menu.addEventListener('click', () => {
    const open = menu.getAttribute('aria-expanded') !== 'true';
    setMenuOpen(open);
    if (open) links.querySelector('button').focus();
  });
  document.addEventListener('click', (event) => {
    if (links.classList.contains('is-open') && !menu.contains(event.target)) setMenuOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && links.classList.contains('is-open')) {
      setMenuOpen(false);
      menu.focus();
    }
  });
  document.addEventListener('focusin', (event) => {
    if (links.classList.contains('is-open') && !links.contains(event.target) && !menu.contains(event.target)) {
      setMenuOpen(false);
    }
  });
  document.getElementById('navLaunchBtn').addEventListener('click', () => openApp('scanner'));
  document.getElementById('backToSiteBtn').addEventListener('click', () => showWebsite());

  // Event delegation for [data-open-app], [data-jump-view], and .app-tab so static and
  // dynamically rendered navigation buttons (including Portfolio Simulator CTAs) always work cleanly.
  document.addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const jumpBtn = target.closest('[data-jump-view]');
    if (jumpBtn) {
      const destView = jumpBtn.getAttribute('data-jump-view');
      if (destView) {
        ev.preventDefault();
        const mappedDest = normalizeViewName(destView);
        const isPortfolioDest = mappedDest === 'portfolio';
        const attrPrincipal = Number(jumpBtn.getAttribute('data-jump-principal'));
        const principalUsd = isPortfolioDest
          ? Number.isFinite(attrPrincipal) && attrPrincipal >= 100
            ? Math.round(attrPrincipal)
            : getScannedPortfolioUsd()
          : undefined;
        const walletWeights = isPortfolioDest ? computeScannedWalletSleeves() : null;
        openApp(mappedDest, {
          ...(isPortfolioDest
            ? {
                ...(principalUsd ? { principalUsd } : {}),
                ...(walletWeights ? { walletWeights } : {}),
              }
            : {}),
          source: jumpBtn.getAttribute('data-jump-source') || activeView,
        });
      }
      return;
    }

    const openBtn = target.closest('[data-open-app]');
    if (openBtn) {
      const destView = openBtn.getAttribute('data-open-app');
      if (destView) {
        const mappedDest = normalizeViewName(destView);
        const isPortfolioDest = mappedDest === 'portfolio';
        const walletWeights = isPortfolioDest ? computeScannedWalletSleeves() : null;
        openApp(mappedDest, {
          ...(isPortfolioDest
            ? {
                principalUsd: getScannedPortfolioUsd(),
                ...(walletWeights ? { walletWeights } : {}),
              }
            : {}),
          source: 'site-nav',
        });
      }
      return;
    }

    const tabBtn = target.closest('.app-tab[data-view]');
    if (tabBtn) {
      const destView = tabBtn.getAttribute('data-view');
      if (destView) {
        switchView(destView, { source: 'app-tab' });
      }
    }
  });

  function handleHistoryNavigation(source, stateObj = null) {
    closeWalletModal();
    closeReceiptModal();
    const hashView = parseHashView(window.location?.hash || '');
    const appShell = document.getElementById('appShell');
    const appVisible = Boolean(appShell && !appShell.classList.contains('hidden'));
    if (hashView) {
      if (appVisible && activeView === hashView) return;
      openApp(hashView, { source, fromHistory: true });
      return;
    }
    const stateView = stateObj?.view ? parseHashView(`#${stateObj.view}`) : null;
    if (stateObj?.appOpen && stateView) {
      if (appVisible && activeView === stateView) return;
      openApp(stateView, { source, fromHistory: true });
      return;
    }
    if (source === 'popstate' && appVisible && !window.location?.hash) {
      showWebsite({ fromHistory: true });
    }
  }

  window.addEventListener('hashchange', () => {
    handleHistoryNavigation('hashchange', window.history?.state || null);
  });

  window.addEventListener('popstate', (ev) => {
    handleHistoryNavigation('popstate', ev?.state || null);
  });

  document.querySelectorAll('.ui-mode-btn[data-ui-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setUiMode(btn.dataset.uiMode));
  });
  document.getElementById('togglePreservationToolsBtn')?.addEventListener('click', () => {
    toolsVisible[uiMode] = !toolsVisible[uiMode];
    syncWalletTools();
  });

  document.getElementById('bgAgentDock')?.addEventListener('click', () => openApp('scanner'));

  document.getElementById('walletModalCloseBtn')?.addEventListener('click', closeWalletModal);
  document.getElementById('walletModalBackdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeWalletModal();
  });
  document.getElementById('receiptModalCloseBtn')?.addEventListener('click', closeReceiptModal);
  document.getElementById('receiptModalBackdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeReceiptModal();
  });
  document.getElementById('openReceiptModalBtn')?.addEventListener('click', () => {
    openReceiptModal();
  });
  document.getElementById('agentShareReceiptBtn')?.addEventListener('click', () => {
    const activeJob =
      backgroundJobs.find((j) => j.jobId === activeJobId) || backgroundJobs[0] || null;
    openReceiptModal(activeJob);
  });
  document.getElementById('receiptIncludeAddrToggle')?.addEventListener('change', () => {
    renderActiveReceiptCard();
  });
  document.getElementById('receiptDownloadPngBtn')?.addEventListener('click', downloadReceiptPng);
  document.getElementById('receiptCopySummaryBtn')?.addEventListener('click', copyReceiptSummary);
  document.getElementById('receiptShareXBtn')?.addEventListener('click', shareReceiptOnX);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeWalletModal();
      closeReceiptModal();
    }
  });
  document.getElementById('walletModalList').addEventListener('input', ({ target }) => {
    if (target.matches('input[id]')) walletDrafts.set(target.id, target.value);
  });
  document.querySelectorAll('.wallet-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      walletModalError = null;
      walletModalErrorAction = null;
      walletWcPromptOpen = false;
      activeWalletModalTab = tab.dataset.walletTab;
      renderWalletModalContent();
    });
  });

  document.getElementById('heroConnectBtn').addEventListener('click', () => {
    openWalletModal(!getActiveSourceWallet() && getConnectedSolanaAddress() ? 'solana' : 'evm');
  });
  document.querySelector('[data-connect-source]').addEventListener('click', () => openWalletModal('evm'));
  document.getElementById('sourceFamily').addEventListener('change', (event) => selectFamily(event.target.value));
  document.getElementById('scanOptionsBtn').addEventListener('click', (event) => {
    const button = event.currentTarget;
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
  });
  document.getElementById('connectEvmBtn').addEventListener('click', () => openWalletModal('evm'));
  document.getElementById('connectSolBtn').addEventListener('click', () => openWalletModal('solana'));

  document.getElementById('toggleDestEditBtn')?.addEventListener('click', () => {
    const wrap = document.getElementById('destEditWrap');
    if (!wrap) return;
    wrap.classList.toggle('hidden');
    if (!wrap.classList.contains('hidden')) {
      document.getElementById('solanaDestInput')?.focus();
    }
  });

  document.getElementById('toggleFeeDrawerBtn')?.addEventListener('click', () => {
    document.getElementById('feeOptionsDrawer')?.classList.toggle('hidden');
  });

  document.querySelectorAll('.family-pill[data-family]').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectFamily(btn.dataset.family);
      if (!btn.getClientRects().length) document.getElementById('sourceFamily').focus();
    });
  });

  const openSolanaMonitorForAddress = (addr) => {
    openApp('scanner');
    ensurePreservationToolsLoaded()
      .then(() => {
        window.dispatchEvent(
          new CustomEvent('turgalium:solana-address-active', {
            detail: { address: addr, refresh: false },
          })
        );
      })
      .catch(() => {});
    showToast(`Monitoring live Solana positions for ${shortAddr(addr)}`);
  };

  document.getElementById('heroScanForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('heroWalletInput');
    const addr = input?.value.trim();
    if (addr) {
      const detected = detectAddressFamily(addr);
      if (!detected && isValidSolanaBase58(addr)) {
        openSolanaMonitorForAddress(addr);
        return;
      }
      if (detected && detected !== activeFamily) {
        activeFamily = detected;
        updateFamilyChrome();
      }
      runScan({ address: addr, family: detected || activeFamily, autoOpen: true });
    } else {
      showToast('Enter a wallet address to scan.');
      input?.focus();
    }
  });

  for (const id of ['appEvmInput', 'heroWalletInput']) {
    document.getElementById(id).addEventListener('input', ({ target }) => {
      const val = target.value.trim();
      const sibling = id === 'appEvmInput' ? 'heroWalletInput' : 'appEvmInput';
      document.getElementById(sibling).value = target.value;
      dismissAgentHandoff();
      if (currentScan || document.getElementById('appScanBtn').disabled) discardSourceResults();
      // At 40 hex characters a partially typed Move address resembles EVM.
      // Defer that one switch until submit, when the length is final.
      const detected = detectAddressFamily(val);
      if ((activeFamily === 'aptos' || activeFamily === 'sui') && /^0x[0-9a-f]{40}$/i.test(val)) return;
      if (detected && detected !== activeFamily) {
        activeFamily = detected;
        updateFamilyChrome();
      }
    });
  }

  document.getElementById('appScanForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('appEvmInput');
    const addr = input?.value.trim();
    if (addr) {
      const detected = detectAddressFamily(addr);
      if (!detected && isValidSolanaBase58(addr)) {
        openSolanaMonitorForAddress(addr);
        return;
      }
      if (detected && detected !== activeFamily) {
        activeFamily = detected;
        updateFamilyChrome();
      }
      runScan({ address: addr, family: detected || activeFamily, autoOpen: false });
    } else {
      showToast('Enter a wallet address to scan.');
      input?.focus();
    }
  });

  const solInputEl = document.getElementById('solanaDestInput');
  const onSolDestEdited = () => {
    const val = solInputEl?.value?.trim() || '';
    const connectedSol = getConnectedSolanaAddress();
    if (!connectedSol || val !== connectedSol) {
      manualDestConfirmedAddress = null;
      const chk = document.getElementById('manualDestConfirmChk');
      if (chk) chk.checked = false;
    }
    syncDestinationUiState();
    if (solDestDebounceTimer) clearTimeout(solDestDebounceTimer);
    solDestDebounceTimer = setTimeout(() => {
      const latestVal = solInputEl?.value?.trim() || '';
      if (isValidSolanaBase58(latestVal)) {
        ensurePreservationToolsLoaded()
          .then(() => {
            window.dispatchEvent(
              new CustomEvent('turgalium:solana-address-active', {
                detail: { address: latestVal, refresh: false },
              })
            );
          })
          .catch(() => {});
      } else if (!latestVal && !getConnectedSolanaAddress()) {
        window.dispatchEvent(
          new CustomEvent('turgalium:solana-address-active', {
            detail: { address: '', refresh: false },
          })
        );
      }
    }, 240);
  };
  solInputEl?.addEventListener('input', onSolDestEdited);
  solInputEl?.addEventListener('change', () => {
    onSolDestEdited();
    recomputePlan();
    refreshSolanaBalance();
  });
  document.getElementById('manualDestConfirmChk')?.addEventListener('change', (e) => {
    const val = solInputEl?.value?.trim() || '';
    if (e.target.checked) {
      if (!isValidSolanaBase58(val)) {
        e.target.checked = false;
        manualDestConfirmedAddress = null;
        showToast('Enter a valid Solana address before confirming.');
      } else {
        manualDestConfirmedAddress = val;
      }
    } else {
      manualDestConfirmedAddress = null;
    }
    syncDestinationUiState();
  });
  document.getElementById('permit2Toggle').addEventListener('change', recomputePlan);
  document.getElementById('burnToggle').addEventListener('change', (e) => {
    if (currentScan?.assets) {
      for (const a of currentScan.assets) {
        if (a.action === 'BURN_ZERO_LIQUIDITY') {
          if (e.target.checked) selectedAssetIds.add(a.id);
          else selectedAssetIds.delete(a.id);
        }
      }
    }
    recomputePlan();
  });
  document.getElementById('bridgePrefSelect')?.addEventListener('change', recomputePlan);

  document.querySelectorAll('.contract-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeContractId = btn.dataset.contractId || 'router';
      renderActiveContract();
    });
  });

  subscribeWalletDiscovery(() => {
    const modal = document.getElementById('walletModalBackdrop');
    if (modal && !modal.classList.contains('hidden')) {
      renderWalletModalContent();
    }
  });

  document.querySelectorAll('.seg-opt[data-out-asset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      outputAsset = btn.dataset.outAsset;
      syncOutputSelection();
      recomputePlan();
    });
  });

  for (const btn of document.querySelectorAll('.result-disclosure')) {
    btn.addEventListener('click', () => {
      btn.setAttribute('aria-expanded', String(btn.getAttribute('aria-expanded') !== 'true'));
    });
  }
  document.getElementById('scanChain').addEventListener('change', (event) => {
    activeChainFilter = event.target.value;
    renderAssetList();
  });
  const typePicker = document.getElementById('scanType');
  const filters = document.querySelectorAll('.filter-pill');
  const filterByType = (value) => {
    activeFilter = value;
    filters.forEach((btn) => btn.classList.toggle('active', btn.dataset.filter === value));
    renderDustStrategyBanner();
    renderAssetList();
  };
  for (const btn of filters) {
    const value = btn.dataset.filter;
    if (!PRO_ONLY_FILTERS.has(value)) typePicker.add(new Option(value === 'all' ? 'All assets' : btn.textContent, value));
    btn.addEventListener('click', () => filterByType(value));
  }
  typePicker.addEventListener('change', () => filterByType(typePicker.value));

  document.getElementById('selectDustBtn')?.addEventListener('click', selectConvertibleDust);

  document.getElementById('toggleUnifyBarBtn')?.addEventListener('click', () => {
    const bar = document.getElementById('unifiedWalletsBar');
    if (!bar) return;
    if (!unifiedWallets.length && currentScan?.walletAddress && !currentScan.walletAddress.includes(',')) {
      unifiedWallets.push({
        address: currentScan.walletAddress,
        label: currentScan.walletLabel || shortAddr(currentScan.walletAddress),
        family: currentScan.family || activeFamily,
      });
    }
    bar.classList.toggle('hidden');
    renderUnifiedWalletsBar();
  });

  document.getElementById('unifiedAddForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const addrIn = document.getElementById('unifiedWalletInput');
    const lblIn = document.getElementById('unifiedWalletLabelInput');
    const addr = addrIn?.value.trim();
    if (!addr) return;
    if (!unifiedWallets.length && currentScan?.walletAddress && !currentScan.walletAddress.includes(',')) {
      unifiedWallets.push({
        address: currentScan.walletAddress,
        label: currentScan.walletLabel || shortAddr(currentScan.walletAddress),
        family: currentScan.family || activeFamily,
      });
    }
    if (!unifiedWallets.some((w) => w.address.toLowerCase() === addr.toLowerCase())) {
      unifiedWallets.push({
        address: addr,
        label: lblIn?.value.trim() || shortAddr(addr),
      });
    }
    if (addrIn) addrIn.value = '';
    if (lblIn) lblIn.value = '';
    await runUnifiedScan();
  });

  document.getElementById('adminSessionUnlockForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('adminSessionTokenInput');
    const btn = document.getElementById('adminSessionUnlockBtn');
    const candidate = input?.value?.trim() || '';
    if (!candidate) {
      showToast('Enter your X-Turgalium-Admin-Session token to unlock.');
      input?.focus();
      return;
    }
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Verifying…';
    }
    try {
      const res = await fetch('/api/plugin/setup', {
        headers: {
          'Content-Type': 'application/json',
          'X-Turgalium-Admin-Session': candidate,
        },
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody?.error || 'Invalid admin session token.');
      }
      adminSessionToken = candidate;
      try {
        window.sessionStorage?.setItem(ADMIN_SESSION_STORAGE_KEY, candidate);
      } catch {
        // ignore storage errors
      }
      if (input) input.value = '';
      showToast('Admin session unlocked.');
      window.dispatchEvent(new CustomEvent('turgalium:admin-unlocked'));
      await Promise.all([syncBackgroundJobs(), loadAgentsAndPlugins()]);
    } catch (err) {
      showToast(err?.message || 'Invalid admin session token.');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Unlock';
      }
    }
  });

  document.getElementById('createMandateForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isAdminLocked()) {
      showToast('Admin session required — unlock above or run Turgalium locally to grant spending mandates.');
      document.getElementById('adminSessionTokenInput')?.focus();
      return;
    }
    const solDest = requireVerifiedSolanaDestination('create an agent mandate');
    if (!solDest) return;
    const owner = getActiveSourceWallet()?.address || currentScan?.walletAddress?.split(',')[0] || '0x0000000000000000000000000000000000000001';
    const actions = Array.from(document.querySelectorAll('input[name="mandateAction"]:checked')).map((el) => el.value);
    if (!actions.length) {
      showToast('Select at least one allowed action for the agent mandate.');
      return;
    }
    try {
      const created = await api('/api/agents/mandates', {
        method: 'POST',
        body: JSON.stringify({
          name: document.getElementById('mandateNameInput')?.value.trim(),
          ownerAddress: owner,
          lockedSolanaRecipient: solDest,
          maxPerTxUsd: Number(document.getElementById('mandateMaxTxInput')?.value || 250),
          dailyCapUsd: Number(document.getElementById('mandateDailyCapInput')?.value || 1000),
          autoApproveUnderUsd: Number(document.getElementById('mandateAutoTierInput')?.value || 50),
          allowedActions: actions,
        }),
      });
      showToast(`Granted TurgaliumAgentVault mandate (${created.mandateId})`);
      await loadAgentsAndPlugins();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('mandateConnectSolBtn')?.addEventListener('click', () => openWalletModal('solana'));

  document.getElementById('copyIssuedTokenBtn')?.addEventListener('click', async () => {
    if (!latestIssuedToken?.token) return;
    await navigator.clipboard?.writeText(latestIssuedToken.token).catch(() => {});
    showToast('Copied API token.');
  });

  document.getElementById('copyClaudeMcpBtn')?.addEventListener('click', async () => {
    const cfg = buildRenderedClaudeDesktopConfig();
    if (!cfg) {
      showToast('Claude Desktop MCP config is not available yet.');
      return;
    }
    await navigator.clipboard?.writeText(JSON.stringify(cfg, null, 2)).catch(() => {});
    showToast(
      isAdminLocked()
        ? 'Copied self-host Claude Desktop MCP template JSON.'
        : lastIssuedTokens.claude_mcp
        ? 'Copied Claude Desktop MCP config (with your token).'
        : 'Copied Claude Desktop MCP config JSON.'
    );
  });

  document.getElementById('copyClaudeCliBtn')?.addEventListener('click', async () => {
    const cmd = buildRenderedClaudeCliCommand();
    if (!cmd) {
      showToast('Claude Code CLI command is not available yet.');
      return;
    }
    await navigator.clipboard?.writeText(cmd).catch(() => {});
    showToast(
      isAdminLocked()
        ? 'Copied self-host Claude Code CLI template command.'
        : lastIssuedTokens.claude_mcp
        ? 'Copied Claude Code CLI command (with your token).'
        : 'Copied Claude Code CLI command.'
    );
  });

  document.getElementById('copyChatgptUrlBtn')?.addEventListener('click', async () => {
    const openApiUrl =
      pluginSetupData?.chatgptOpenApiUrl ||
      `${window.location?.origin || 'http://127.0.0.1:4321'}/openapi.json`;
    await navigator.clipboard?.writeText(openApiUrl).catch(() => {});
    showToast('Copied ChatGPT OpenAPI 3.1 URL.');
  });

  document.getElementById('issueGptTokenBtn')?.addEventListener('click', async () => {
    if (isAdminLocked()) {
      showToast('Admin session required — unlock above or run Turgalium locally to mint ChatGPT tokens.');
      document.getElementById('adminSessionTokenInput')?.focus();
      return;
    }
    try {
      const issued = await api('/api/plugin/tokens', {
        method: 'POST',
        body: JSON.stringify({ label: 'ChatGPT Custom GPT Action', client: 'chatgpt_action' }),
      });
      lastIssuedTokens.chatgpt_action = issued.token;
      latestIssuedToken = { client: 'chatgpt_action', label: 'ChatGPT Token', token: issued.token };
      await navigator.clipboard?.writeText(issued.token).catch(() => {});
      showToast(`Generated & copied ChatGPT token (${issued.record.tokenPreview})`);
      await loadAgentsAndPlugins();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('issueMcpTokenBtn')?.addEventListener('click', async () => {
    if (isAdminLocked()) {
      showToast('Admin session required — unlock above or run Turgalium locally to mint Claude MCP tokens.');
      document.getElementById('adminSessionTokenInput')?.focus();
      return;
    }
    try {
      const issued = await api('/api/plugin/tokens', {
        method: 'POST',
        body: JSON.stringify({ label: 'Claude MCP HTTP Bearer', client: 'claude_mcp' }),
      });
      lastIssuedTokens.claude_mcp = issued.token;
      latestIssuedToken = { client: 'claude_mcp', label: 'Claude MCP Token', token: issued.token };
      await navigator.clipboard?.writeText(issued.token).catch(() => {});
      showToast(`Generated & copied Claude token (${issued.record.tokenPreview}) — filled into config below.`);
      await loadAgentsAndPlugins();
    } catch (err) {
      showToast(err.message);
    }
  });

  document.getElementById('selectProfitableBtn').addEventListener('click', () => {
    if (!currentScan || !Array.isArray(currentScan.assets)) {
      document.getElementById('appEvmInput').focus();
      showToast('Scan a wallet first to select assets.');
      return;
    }
    selectedAssetIds = new Set(currentScan.assets.filter((a) => a.selectedByDefault).map((a) => a.id));
    recomputePlan();
  });

  document.getElementById('clearSelectionBtn').addEventListener('click', () => {
    selectedAssetIds.clear();
    recomputePlan();
  });

  document.getElementById('extractAllDefiBtn')?.addEventListener('click', () => {
    if (!currentScan) return;
    const readyDefi = currentScan.assets
      .filter(isDefiAsset)
      .filter((a) => normalizeDefiPosition(a, outputAsset).isReady);
    extractDefiAssets(readyDefi, 'All Ready DeFi');
  });

  document.getElementById('runLiveQueueBtn').addEventListener('click', executeSelectedLiveQueue);
  document.getElementById('verifyProofBtn')?.addEventListener('click', runPreSignProof);
  document.querySelectorAll('.mode-opt[data-exec-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setExecutionMode(btn.dataset.execMode));
  });

  document.getElementById('downloadBurnCsvBtn').addEventListener('click', () => {
    if (!currentPlan) return;
    const header = 'chain,symbol,token_address,amount,status,burn_sink,reason';
    const lines = (currentPlan.burnManifest || []).map((b) =>
      [b.chain, b.symbol, b.tokenAddress, b.amount, b.status, b.burnSink, b.reason].map(csvCell).join(',')
    );
    const blob = new Blob([[header, ...lines].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `turgalium-burn-receipt-${Date.now()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Downloaded CSV burn receipt.');
  });

  document.getElementById('copyBurnJsonBtn').addEventListener('click', async () => {
    if (!currentPlan) return;
    await navigator.clipboard?.writeText(JSON.stringify(currentPlan.burnManifest, null, 2)).catch(() => {});
    showToast('Copied JSON burn manifest.');
  });

  document.getElementById('copyContractBtn').addEventListener('click', async () => {
    const list = Array.isArray(contractData?.contracts) ? contractData.contracts : [];
    const chosen = list.find((c) => c.id === activeContractId);
    const src = chosen?.source || contractData?.source || '';
    const title = chosen?.title || 'TurgaliumRouter.sol';
    await navigator.clipboard?.writeText(src).catch(() => {});
    showToast(`Copied ${title}.`);
  });
}

initUiMode();
updateFamilyChrome();
wireEvents();
loadWalletConnectorConfig().then((cfg) => {
  adminSessionRequired = Boolean(cfg?.adminSessionRequired);
  adminSessionLoaded = true;
  syncDestinationUiState();
  window.dispatchEvent(
    new CustomEvent('turgalium:config-loaded', {
      detail: { adminSessionRequired, canAccessAdmin: canAccessAdminRoutes() },
    })
  );
  if (canAccessAdminRoutes()) {
    syncBackgroundJobs();
    if (activeView === 'agents') {
      loadAgentsAndPlugins();
    }
  } else {
    renderAgentsLockedState();
  }
});

const primarySweepCtaEl = document.getElementById('runLiveQueueBtn');
if (primarySweepCtaEl && typeof window.IntersectionObserver === 'function') {
  const ctaIo = new window.IntersectionObserver(
    (entries) => {
      primaryCtaInView = Boolean(entries[0]?.isIntersecting);
      syncMobileStickySweepBar();
    },
    { threshold: 0.1 }
  );
  ctaIo.observe(primarySweepCtaEl);
}
document.getElementById('mobileStickySweepBtn')?.addEventListener('click', () => {
  document.getElementById('runLiveQueueBtn')?.click();
});
window.addEventListener('resize', () => syncMobileStickySweepBar());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (bgPollTimer) syncBackgroundJobs();
  if (inFlightPollTimer) pollInflightBridgesFinality({ manual: false });
});
renderEmptyScanState();
let zeroKeyAiAgent = 'ChatGPT';
let zeroKeyAiOutput = 'USDC';
let zeroKeyAiInitialized = false;
// Each field follows Sweep until explicitly edited, including an intentional blank.
const aiOverrides = new Set();

window.addEventListener('turgalium:preservation-updated', updateWalletButtons);
window.addEventListener('turgalium:solana-mutated', (ev) => {
  if (ev?.detail?.reason === 'rent_reclaim' || ev?.detail?.reason === 'yield_park' || ev?.detail?.reason === 'dust_sweep') {
    refreshSolanaBalance({ refresh: true });
  }
});
window.__turgaliumGetInflightTransfers = (targetAddress = '') => {
  const cleanTarget = String(targetAddress || '').trim();
  return inFlightBridges
    .filter((b) => !cleanTarget || !b.solanaDestination || b.solanaDestination === cleanTarget)
    .slice(0, 8)
    .map((b) => ({
      id: b.id,
      bridge: b.provider,
      sourceChain: b.chainName || b.chain,
      sourceTxHash: b.txHash,
      solanaTxHash: b.solanaTxHash || undefined,
      amountUsd: b.amountUsd,
      assetSymbol: b.outputAsset || 'USDC',
      status: b.status,
    }));
};

initInflightBridgeTracker();
registerServiceWorker();
initZeroKeyAiLaunchpad();
// Hydrate ?wallet= / ?view=ai deep links BEFORE mounting hero SVG so deep links skip downloading gsap.js
hydrateFromReviewLink();

// Silent zero-popup session restoration for returning users (no-op if never connected or after disconnect)
if (!new URLSearchParams(window.location?.search || '').get('wallet')) {
  restoreRememberedWalletSession({
    onAccountsChanged: (next) => {
      workspacePrewarmer.clearAll();
      clearClientHydrateSnapshots();
      revokeAutoSignSession();
      updateWalletButtons();
      if (next) {
        runScan({ address: next, autoOpen: true });
      } else if (activeFamily === 'evm') {
        resetEvmScanState();
      } else {
        renderStepHooksStrip();
      }
    },
    onChainChanged: () => {
      updateWalletButtons();
      renderStepHooksStrip();
    },
    onSolanaAccountChanged: buildSolanaAccountChangedHandler(),
  })
    .then(async (restored) => {
      if (!restored?.evm && !restored?.solana) return;
      if (restored.solana?.address) {
        const solInput = document.getElementById('solanaDestInput');
        if (solInput && !solInput.value.trim()) {
          solInput.value = restored.solana.address;
          manualDestConfirmedAddress = null;
          syncDestinationUiState();
        }
      }
      updateWalletButtons();
      // A deep link or a tab chosen during reconnect already set the view.
      // Keep an interrupted strategy visible while restoring wallet balances.
      const openScanner = viewRevision === 0;
      if (restored.evm?.address) {
        await runScan({ address: restored.evm.address, autoOpen: openScanner });
      } else if (restored.solana?.address) {
        if (openScanner) openApp('scanner');
        await refreshSolanaBalance();
      }
    })
    .catch(() => {});
}

const heroCanvasEl = document.getElementById('turgaliumHeroCanvas');
if (heroCanvasEl) {
  if (!document.getElementById('siteShell')?.classList.contains('hidden')) {
    ensureHeroScene();
  }
  if (typeof window.IntersectionObserver === 'function') {
    const heroIo = new window.IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        const siteVisible = !document.getElementById('siteShell')?.classList.contains('hidden');
        if (entry && entry.isIntersecting && siteVisible) {
          ensureHeroScene().then((scene) => scene?.setPaused(false));
        } else {
          heroScene?.setPaused(true);
        }
      },
      { threshold: 0.25 }
    );
    heroIo.observe(heroCanvasEl);
  }
}

async function runUnifiedScan() {
  if (!unifiedWallets.length) return;
  const seq = ++scanSeq;
  planSeq++;
  setScanBusy(false);
  const btn = document.getElementById('unifiedAddSubmitBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Unifying…';
  }
  try {
    await ensurePreservationLoaded().catch(() => {});
    if (seq !== scanSeq) return;
    const scan = await api('/api/scan/unified', {
      method: 'POST',
      body: JSON.stringify({
        wallets: unifiedWallets,
        hasSolanaUsdcAta: solanaBalances ? Boolean(solanaBalances.hasUsdcAta) : undefined,
      }),
    });
    if (seq !== scanSeq) return;
    dismissAgentHandoff();
    currentScan = scan;
    for (const btn of document.querySelectorAll('.result-disclosure')) btn.setAttribute('aria-expanded', 'false');
    activeChainFilter = 'all';
    selectedAssetIds = new Set(scan.assets.filter((a) => a.selectedByDefault).map((a) => a.id));
    renderUnifiedWalletsBar();
    await recomputePlan();
    if (seq !== scanSeq) return;
    showToast(`Unified ${scan.unifiedWallets?.length || unifiedWallets.length} wallets across ${scan.chains.filter((c) => c.assetCount > 0).length} active chains.`);
  } catch (err) {
    if (seq === scanSeq) showToast(err.message);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Add & Unify';
    }
  }
}

function renderUnifiedWalletsBar() {
  const pillsHost = document.getElementById('unifiedWalletPills');
  if (!pillsHost) return;
  const summaries = currentScan?.unifiedWallets || [];
  if (!unifiedWallets.length) {
    pillsHost.innerHTML = `<span class="muted-xs">Add 2+ wallets (EVM, Cosmos, Sui, Aptos, TON, Tron, Bitcoin) to consolidate them into one Solana sweep.</span>`;
    return;
  }
  pillsHost.innerHTML = unifiedWallets
    .map((w, idx) => {
      const s = summaries.find((u) => u.address.toLowerCase() === w.address.toLowerCase());
      const usdTag = s ? ` · ${fmtUsd(s.grossUsd)}` : '';
      return `
        <span class="unified-wallet-pill mono">
          <span>${escapeHtml(w.label || shortAddr(w.address))}${escapeHtml(usdTag)}</span>
          <button type="button" class="unified-wallet-remove" data-remove-unified="${idx}" aria-label="Remove wallet">×</button>
        </span>
      `;
    })
    .join('');

  pillsHost.querySelectorAll('[data-remove-unified]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = Number(btn.dataset.removeUnified);
      unifiedWallets.splice(idx, 1);
      renderUnifiedWalletsBar();
      if (unifiedWallets.length >= 1) {
        await runUnifiedScan();
      }
    });
  });
}

function renderDustStrategyBanner() {
  const host = document.getElementById('dustStrategyBanner');
  if (!host) return;
  if (!lastDustPlan || !lastDustPlan.convertibleCount || activeFilter !== 'dust') {
    host.classList.add('hidden');
    host.innerHTML = '';
    return;
  }

  const instantCount = safeInt(lastDustPlan.instantSingleSigCount);
  const legacyCount = safeInt(lastDustPlan.multiInputSwapCount);
  const naiveSigs = safeInt(lastDustPlan.totalNaiveLegacySignatures);
  const optSigs = safeInt(lastDustPlan.totalOptimizedLegacySignatures);
  const savedSigs = safeInt(lastDustPlan.totalSignaturesEliminated);
  const eip5792Sigs = safeInt(lastDustPlan.totalEip5792Signatures);

  const lanePills = [];
  const pro = isProMode();
  if (instantCount > 0) {
    lanePills.push(
      `<span class="dust-lane-pill is-instant">${pro ? `1-Sig Gasless: ${instantCount} (Permit2 / EIP-2612)` : `1-Click Gasless: ${instantCount} ${instantCount === 1 ? 'token' : 'tokens'}`}</span>`
    );
  }
  if (legacyCount > 0) {
    lanePills.push(
      `<span class="dust-lane-pill is-multi">${pro ? `Consolidated Swap: ${legacyCount} legacy ERC-20` : `Combined Swap: ${legacyCount} ${legacyCount === 1 ? 'token' : 'tokens'}`}</span>`
    );
  }
  if (savedSigs > 0) {
    lanePills.push(
      `<span class="dust-lane-pill is-saved">${pro ? `${naiveSigs} → ${optSigs} wallet prompts (−${savedSigs}) · ${eip5792Sigs} batched` : `Saves ${savedSigs} wallet ${savedSigs === 1 ? 'popup' : 'popups'}`}</span>`
    );
  }

  const showInstantOnlyBtn = instantCount > 0 && legacyCount > 0;
  const showAllDustBtn =
    instantCount > 0 &&
    legacyCount > 0 &&
    selectedAssetIds.size !== lastDustPlan.convertibleAssetIds.length;

  host.innerHTML = `
    <div class="dust-strategy-row">
      <div class="dust-strategy-pills">${lanePills.join('')}</div>
      <div class="dust-strategy-actions">
        ${
          showInstantOnlyBtn
            ? `<button type="button" class="text-action" id="dustInstantLaneBtn">1-Sig lane only (${instantCount})</button>`
            : ''
        }
        ${
          showAllDustBtn
            ? `<button type="button" class="text-action muted" id="dustAllLaneBtn">All dust (${safeInt(lastDustPlan.convertibleCount)})</button>`
            : ''
        }
      </div>
    </div>
  `;
  host.classList.remove('hidden');

  const instantBtn = document.getElementById('dustInstantLaneBtn');
  if (instantBtn) {
    instantBtn.addEventListener('click', async () => {
      selectedAssetIds = new Set(lastDustPlan.instantSingleSigAssetIds || []);
      setExecutionMode('gasless');
      await recomputePlan();
      renderDustStrategyBanner();
      showToast(
        `Selected ${instantCount} Permit2/EIP-2612 dust token(s) in 1-Signature Gasless mode (0 per-token approvals).`
      );
    });
  }
  const allBtn = document.getElementById('dustAllLaneBtn');
  if (allBtn) {
    allBtn.addEventListener('click', async () => {
      selectedAssetIds = new Set(lastDustPlan.convertibleAssetIds || []);
      await recomputePlan();
      renderDustStrategyBanner();
    });
  }
}

async function selectConvertibleDust() {
  if (!currentScan) return;
  const seq = scanSeq;
  try {
    const dustPlan = await api('/api/dust/plan', {
      method: 'POST',
      body: JSON.stringify({
        scan: currentScan,
        maxDustThresholdUsd: 25,
        protocolFeeBps: getActiveProtocolFeeBps(),
        hasSolanaUsdcAta: solanaBalances ? Boolean(solanaBalances.hasUsdcAta) : undefined,
      }),
    });
    if (seq !== scanSeq) return;
    lastDustPlan = dustPlan;
    if (!dustPlan.convertibleAssetIds?.length) {
      renderDustStrategyBanner();
      showToast(`Found ${safeInt(dustPlan.totalDustAssetsFound)} dust tokens — none are net-positive after fees/gas (negative-ROI protected).`);
      return;
    }
    batchRescuedDustIds = new Set(dustPlan.convertibleAssetIds);
    selectedAssetIds = new Set(dustPlan.convertibleAssetIds);
    activeChainFilter = 'all';
    activeFilter = 'dust';
    document.querySelectorAll('.filter-pill').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'dust'));
    await recomputePlan();
    renderDustStrategyBanner();
    const sigPart =
      dustPlan.totalSignaturesEliminated > 0
        ? ` · ${safeInt(dustPlan.totalNaiveLegacySignatures)}→${safeInt(dustPlan.totalOptimizedLegacySignatures)} EOA prompts`
        : '';
    showToast(
      `Selected ${safeInt(dustPlan.convertibleCount)} convertible dust tokens (est. $${safeNum(dustPlan.estimatedNetSolanaUsdc).toFixed(2)} USDC · +$${safeNum(dustPlan.totalBatchRescueGainUsd).toFixed(2)} batch rescue gain${sigPart}).`
    );
  } catch (err) {
    showToast(err.message);
  }
}

function buildSelfHostTemplateSetup() {
  const origin = (typeof window !== 'undefined' && window.location?.origin) || 'http://127.0.0.1:4321';
  return {
    claudeDesktopConfig: {
      mcpServers: {
        turgalium: {
          command: 'node',
          args: ['dist/src/mcp/server.js'],
          env: {
            TURGALIUM_API_URL: origin,
            TURGALIUM_API_TOKEN: '<MINT_TOKEN_ON_SELF_HOSTED_INSTANCE>',
          },
        },
      },
    },
    claudeCodeCommand: `claude mcp add --transport http turgalium ${origin}/mcp --header "Authorization: Bearer <MINT_TOKEN_ON_SELF_HOSTED_INSTANCE>"`,
    chatgptPluginManifestUrl: `${origin}/.well-known/ai-plugin.json`,
    chatgptOpenApiUrl: `${origin}/openapi.json`,
    mcpHttpEndpoint: `${origin}/mcp`,
  };
}

function renderAgentsLockedState() {
  const banner = document.getElementById('agentsAdminLockedBanner');
  banner?.classList.remove('hidden');

  const tabCountEl = document.getElementById('tabApprovalCount');
  if (tabCountEl) {
    setTabCount(tabCountEl, 0);
    tabCountEl.classList.add('muted');
  }
  const metaEl = document.getElementById('approvalsCountMeta');
  if (metaEl) metaEl.textContent = '';

  syncDestinationUiState();

  const approvalsHost = document.getElementById('agentApprovalsHost');
  if (approvalsHost) {
    approvalsHost.innerHTML = `<div class="agents-empty-state">Admin session required to inspect or approve live agent proposals. Unlock above or run Turgalium locally (<code class="code-inline">npm run dev</code>).</div>`;
  }

  const mandatesHost = document.getElementById('agentMandatesHost');
  if (mandatesHost) {
    mandatesHost.innerHTML = `<div class="agents-empty-state">Spending mandates are locked on public deployments. Unlock with your <code class="code-inline">X-Turgalium-Admin-Session</code> token or self-host locally.</div>`;
  }

  const tokHost = document.getElementById('pluginTokensHost');
  if (tokHost) {
    tokHost.innerHTML = `<div class="agents-empty-state">API token minting is locked on public deployments. Unlock above or run locally to generate scoped Claude MCP &amp; ChatGPT bearer tokens.</div>`;
  }

  const tpl = buildSelfHostTemplateSetup();
  const claudeHost = document.getElementById('claudeMcpConfigHost');
  if (claudeHost) claudeHost.textContent = JSON.stringify(tpl.claudeDesktopConfig, null, 2);
  const cmdHost = document.getElementById('claudeCodeCmdHost');
  if (cmdHost) cmdHost.textContent = tpl.claudeCodeCommand;
  const gptHost = document.getElementById('chatgptPluginHost');
  if (gptHost) {
    gptHost.textContent = JSON.stringify(
      {
        manifest: tpl.chatgptPluginManifestUrl,
        openApiSpec: tpl.chatgptOpenApiUrl,
        mcpHttp: tpl.mcpHttpEndpoint,
        auth: 'Bearer <mint token on self-hosted instance>',
      },
      null,
      2
    );
  }
}

async function loadAgentsAndPlugins() {
  if (!canAccessAdminRoutes()) {
    renderAgentsLockedState();
    return;
  }
  try {
    const [mRes, aRes, pRes] = await Promise.all([
      api('/api/agents/mandates'),
      api('/api/agents/approvals'),
      api('/api/plugin/setup'),
    ]);
    agentMandates = mRes.mandates || [];
    agentApprovals = aRes.approvals || [];
    pluginSetupData = pRes;
    document.getElementById('agentsAdminLockedBanner')?.classList.add('hidden');
    renderAgentsAndPlugins();
  } catch {
    if (adminSessionRequired) {
      adminSessionToken = '';
      try {
        window.sessionStorage?.removeItem(ADMIN_SESSION_STORAGE_KEY);
      } catch {
        // ignore
      }
      renderAgentsLockedState();
    }
  }
}

function buildRenderedClaudeDesktopConfig() {
  if (!pluginSetupData?.claudeDesktopConfig) {
    return isAdminLocked() ? buildSelfHostTemplateSetup().claudeDesktopConfig : null;
  }
  const cloned = JSON.parse(JSON.stringify(pluginSetupData.claudeDesktopConfig));
  if (lastIssuedTokens.claude_mcp && cloned?.mcpServers?.turgalium?.env) {
    cloned.mcpServers.turgalium.env.TURGALIUM_API_TOKEN = lastIssuedTokens.claude_mcp;
  }
  return cloned;
}

function buildRenderedClaudeCliCommand() {
  if (!pluginSetupData?.claudeCodeCommand) {
    return isAdminLocked() ? buildSelfHostTemplateSetup().claudeCodeCommand : '';
  }
  if (lastIssuedTokens.claude_mcp) {
    return pluginSetupData.claudeCodeCommand.replace('<TURGALIUM_API_TOKEN>', lastIssuedTokens.claude_mcp);
  }
  return pluginSetupData.claudeCodeCommand;
}

function renderAgentsAndPlugins() {
  const pendingCount = agentApprovals.filter((a) => a.status === 'pending_approval').length;
  const tabCountEl = document.getElementById('tabApprovalCount');
  if (tabCountEl) {
    setTabCount(tabCountEl, pendingCount);
    tabCountEl.classList.toggle('muted', pendingCount === 0);
  }
  const metaEl = document.getElementById('approvalsCountMeta');
  if (metaEl) metaEl.textContent = pendingCount ? `${pendingCount} pending` : '';

  syncDestinationUiState();

  const approvalsHost = document.getElementById('agentApprovalsHost');
  if (approvalsHost) {
    if (!agentApprovals.length) {
      approvalsHost.innerHTML = `<div class="muted-xs" style="padding:10px 0;">No permission requests yet.</div>`;
    } else {
      approvalsHost.innerHTML = agentApprovals
        .map((req) => {
          const isPending = req.status === 'pending_approval';
          const isApproved = req.status === 'approved' || req.status === 'auto_approved_by_mandate';
          const badgeClass = isPending ? 'roi-low' : isApproved ? 'roi-worth' : 'roi-neg';
          const clientLabel =
            req.client === 'claude_mcp'
              ? 'Claude MCP'
              : req.client === 'chatgpt_action'
              ? 'ChatGPT Action'
              : 'Smart-Contract Agent';
          return `
            <div class="approval-card ${isPending ? 'is-pending' : isApproved ? 'is-approved' : ''}">
              <div class="approval-card-head">
                <div>
                  <strong>${escapeHtml(req.summary)}</strong>
                  <div class="muted-xs mono">${escapeHtml(clientLabel)} · ${escapeHtml(req.actionType)} · ${escapeHtml(req.chains.join(', ') || 'multi-chain')}</div>
                </div>
                <span class="roi-pill ${badgeClass}">${escapeHtml(req.status.replaceAll('_', ' '))}</span>
              </div>
              <div class="muted-xs mono">Est. $${Number(req.estimatedNetUsdc).toFixed(2)} USDC arriving on Solana (from $${Number(req.grossUsd).toFixed(2)})</div>
              <div class="muted-xs">${escapeHtml(req.decisionReason || '')}</div>
              <details class="more-details">
                <summary class="more-details-summary">Technical request details</summary>
                <div class="more-details-body mono">
                  <div>Destination: ${escapeHtml(shortAddr(req.solanaDestination))}</div>
                  <div>Request Digest: ${escapeHtml(shortAddr(req.requestDigestSha256))}</div>
                </div>
              </details>
              ${
                isPending
                  ? `<div class="btn-row" style="margin-top:4px;">
                      <button type="button" class="btn-pill-dark btn-sm" data-decide-approval="${escapeHtml(req.approvalId)}" data-decision="approve">Approve Permission</button>
                      <button type="button" class="btn-outline-sm" data-decide-approval="${escapeHtml(req.approvalId)}" data-decision="reject">Reject</button>
                    </div>`
                  : ''
              }
            </div>
          `;
        })
        .join('');

      approvalsHost.querySelectorAll('[data-decide-approval]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await api(`/api/agents/approvals/${encodeURIComponent(btn.dataset.decideApproval)}/decide`, {
              method: 'POST',
              body: JSON.stringify({ decision: btn.dataset.decision }),
            });
            showToast(btn.dataset.decision === 'approve' ? 'Permission approved.' : 'Permission rejected.');
            await loadAgentsAndPlugins();
          } catch (err) {
            showToast(err.message);
          }
        });
      });
    }
  }

  const mandatesHost = document.getElementById('agentMandatesHost');
  if (mandatesHost) {
    if (!agentMandates.length) {
      mandatesHost.innerHTML = `<div class="muted-xs">No active spending rules.</div>`;
    } else {
      mandatesHost.innerHTML = agentMandates
        .map(
          (m) => `
          <div class="mandate-card">
            <div class="approval-card-head">
              <div>
                <strong>${escapeHtml(m.name)}</strong>
                <div class="muted-xs mono">${escapeHtml(m.mandateId)} · Locked → ${escapeHtml(shortAddr(m.lockedSolanaRecipient))}</div>
              </div>
              <span class="roi-pill ${m.active ? 'roi-worth' : 'roi-neg'}">${m.active ? 'Active' : 'Revoked'}</span>
            </div>
            <div class="muted-xs mono">Limits: up to $${safeNum(m.maxPerTxUsd)} per sweep · $${safeNum(m.remainingDailyUsd)} of $${safeNum(m.dailyCapUsd)} left today · Auto-approves under $${safeNum(m.autoApproveUnderUsd)}</div>
            <details class="more-details">
              <summary class="more-details-summary">Allowed actions &amp; mandate ID</summary>
              <div class="more-details-body mono">
                <div>Actions: ${escapeHtml((m.allowedActions || []).join(', '))}</div>
                <div>Mandate ID: ${escapeHtml(m.mandateId)}</div>
              </div>
            </details>
            ${
              m.active
                ? `<div><button type="button" class="btn-outline-sm" data-revoke-mandate="${escapeHtml(m.mandateId)}">Revoke Mandate</button></div>`
                : ''
            }
          </div>
        `
        )
        .join('');

      mandatesHost.querySelectorAll('[data-revoke-mandate]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api(`/api/agents/mandates/${encodeURIComponent(btn.dataset.revokeMandate)}/revoke`, {
              method: 'POST',
            });
            showToast('Mandate revoked immediately.');
            await loadAgentsAndPlugins();
          } catch (err) {
            showToast(err?.message || 'Failed to revoke mandate.');
          } finally {
            btn.disabled = false;
          }
        });
      });
    }
  }

  if (pluginSetupData) {
    const banner = document.getElementById('issuedTokenBanner');
    const bannerTitle = document.getElementById('issuedTokenBannerTitle');
    const bannerVal = document.getElementById('issuedTokenBannerValue');
    if (banner && bannerTitle && bannerVal) {
      if (latestIssuedToken?.token) {
        banner.classList.remove('hidden');
        bannerTitle.textContent = `${latestIssuedToken.label} ready`;
        bannerVal.textContent = latestIssuedToken.token;
      } else {
        banner.classList.add('hidden');
      }
    }

    const claudeFilledBadge = document.getElementById('claudeTokenFilledBadge');
    claudeFilledBadge?.classList.toggle('hidden', !lastIssuedTokens.claude_mcp);

    const claudeHost = document.getElementById('claudeMcpConfigHost');
    if (claudeHost) claudeHost.textContent = JSON.stringify(buildRenderedClaudeDesktopConfig(), null, 2);
    const cmdHost = document.getElementById('claudeCodeCmdHost');
    if (cmdHost) cmdHost.textContent = buildRenderedClaudeCliCommand();
    const gptHost = document.getElementById('chatgptPluginHost');
    if (gptHost) {
      gptHost.textContent = JSON.stringify(
        {
          manifest: pluginSetupData.chatgptPluginManifestUrl,
          openApiSpec: pluginSetupData.chatgptOpenApiUrl,
          mcpHttp: pluginSetupData.mcpHttpEndpoint,
          auth: lastIssuedTokens.chatgpt_action
            ? `Bearer ${lastIssuedTokens.chatgpt_action}`
            : 'Bearer <generate ChatGPT token above>',
        },
        null,
        2
      );
    }

    const tokHost = document.getElementById('pluginTokensHost');
    if (tokHost) {
      const toks = pluginSetupData.tokens || [];
      tokHost.innerHTML = toks.length
        ? toks
            .map(
              (t) => `
              <div class="mandate-card">
                <div class="approval-card-head">
                  <div>
                    <strong>${escapeHtml(t.label)}</strong>
                    <div class="muted-xs mono">${escapeHtml(t.tokenPreview)} · Scopes: ${escapeHtml(t.scopes.join(', '))}</div>
                  </div>
                  ${
                    t.revoked
                      ? `<span class="roi-pill roi-neg">Revoked</span>`
                      : `<button type="button" class="btn-outline-sm" data-revoke-token="${escapeHtml(t.tokenId)}" data-token-client="${escapeHtml(t.client || '')}">Revoke</button>`
                  }
                </div>
              </div>
            `
            )
            .join('')
        : `<div class="muted-xs">No API tokens yet.</div>`;

      tokHost.querySelectorAll('[data-revoke-token]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.disabled = true;
          try {
            await api(`/api/plugin/tokens/${encodeURIComponent(btn.dataset.revokeToken)}/revoke`, {
              method: 'POST',
            });
            const client = btn.dataset.tokenClient;
            if (client && lastIssuedTokens[client]) lastIssuedTokens[client] = null;
            if (latestIssuedToken && latestIssuedToken.client === client) latestIssuedToken = null;
            showToast('AI plugin token revoked.');
            await loadAgentsAndPlugins();
          } catch (err) {
            showToast(err?.message || 'Failed to revoke AI plugin token.');
          } finally {
            btn.disabled = false;
          }
        });
      });
    }
  }
}


// =====================================================================
// PERSISTENT IN-FLIGHT BRIDGE TRACKER (localStorage < 24h)
// Tracks CCTP V2, Mayan, Relay, LI.FI & cross-chain bridge legs across
// page reloads with live finality status & 1-tap Solana claiming.
// =====================================================================
function normalizeBridgeProviderLabel(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'Bridge';
  if (s.includes('cctp') || s.includes('circle')) return 'CCTP V2';
  if (s.includes('mayan')) return 'Mayan';
  if (s.includes('relay')) return 'Relay';
  if (s.includes('lifi') || s.includes('li.fi')) return 'LI.FI';
  if (s.includes('debridge') || s.includes('dln')) return 'deBridge';
  if (s.includes('gasless')) return 'Gasless Relay';
  if (s.includes('eip5792')) return 'Batch Bridge';
  return String(raw).trim().slice(0, 24);
}

function isCctpBridgeEntry(entry) {
  if (!entry) return false;
  if (entry.requiresSolanaClaim) return true;
  const p = String(entry.provider || '').toLowerCase();
  return p.includes('cctp') || p.includes('circle');
}

function isTrackableBridgeTxHash(hash) {
  if (typeof hash !== 'string') return false;
  const h = hash.trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(h)) return true;
  return /^[A-Za-z0-9_-]{16,128}$/.test(h);
}

function formatRelativeAgeShort(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - safeNum(ts)) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}

function sanitizeInflightBridgeRecord(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const chain = String(raw.chain || '').trim().slice(0, 48);
  const txHash = String(raw.txHash || '').trim();
  if (!chain || !isTrackableBridgeTxHash(txHash)) return null;
  const now = Date.now();
  const timestamp = safeNum(raw.timestamp) > 0 ? safeNum(raw.timestamp) : now;
  if (now - timestamp >= INFLIGHT_BRIDGE_MAX_AGE_MS) return null;
  if (raw.dismissed) return null;

  const validStatuses = new Set(['confirming', 'relaying', 'attested', 'landed', 'failed']);
  const status = validStatuses.has(raw.status) ? raw.status : 'relaying';
  const id = `${chain.toLowerCase()}:${txHash.toLowerCase()}`;
  return {
    id,
    chain,
    chainName: String(raw.chainName || chain).trim().slice(0, 48),
    provider: String(raw.provider || 'bridge').trim().slice(0, 40),
    txHash,
    requestId: typeof raw.requestId === 'string' ? raw.requestId.trim().slice(0, 128) : '',
    jobId: typeof raw.jobId === 'string' ? raw.jobId.trim().slice(0, 80) : '',
    solanaDestination:
      typeof raw.solanaDestination === 'string' ? raw.solanaDestination.trim().slice(0, 64) : '',
    outputAsset: String(raw.outputAsset || 'USDC').toUpperCase() === 'SOL' ? 'SOL' : 'USDC',
    amountUsd: Math.max(0, safeNum(raw.amountUsd)),
    assetCount: Math.max(1, safeInt(raw.assetCount) || 1),
    explorerUrl: safeHttpUrl(raw.explorerUrl) || '',
    requiresSolanaClaim: Boolean(raw.requiresSolanaClaim),
    status,
    statusText: String(raw.statusText || '').trim().slice(0, 180),
    attestationStatus:
      typeof raw.attestationStatus === 'string' ? raw.attestationStatus.trim().slice(0, 32) : '',
    solanaTxHash:
      typeof raw.solanaTxHash === 'string' && isTrackableBridgeTxHash(raw.solanaTxHash)
        ? raw.solanaTxHash.trim()
        : '',
    timestamp,
    updatedAt: safeNum(raw.updatedAt) > 0 ? safeNum(raw.updatedAt) : now,
  };
}

function saveInflightBridges() {
  try {
    const now = Date.now();
    inFlightBridges = inFlightBridges
      .filter((item) => item && now - safeNum(item.timestamp) < INFLIGHT_BRIDGE_MAX_AGE_MS)
      .slice(0, INFLIGHT_BRIDGE_MAX_ITEMS);
    if (inFlightBridges.length) {
      window.localStorage?.setItem(INFLIGHT_BRIDGES_STORAGE_KEY, JSON.stringify(inFlightBridges));
    } else {
      window.localStorage?.removeItem(INFLIGHT_BRIDGES_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota / privacy mode errors
  }
}

function loadInflightBridges() {
  try {
    const raw = window.localStorage?.getItem(INFLIGHT_BRIDGES_STORAGE_KEY);
    if (!raw) {
      inFlightBridges = [];
      return;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      inFlightBridges = [];
      saveInflightBridges();
      return;
    }
    const seen = new Set();
    const clean = [];
    for (const item of parsed) {
      const sanitized = sanitizeInflightBridgeRecord(item);
      if (sanitized && !seen.has(sanitized.id)) {
        seen.add(sanitized.id);
        clean.push(sanitized);
      }
    }
    inFlightBridges = clean.slice(0, INFLIGHT_BRIDGE_MAX_ITEMS);
    if (inFlightBridges.length !== parsed.length) {
      saveInflightBridges();
    }
  } catch {
    inFlightBridges = [];
  }
}

function ensureInflightPolling() {
  const hasPending = inFlightBridges.some(
    (b) => b.status !== 'landed' && b.status !== 'failed'
  );
  if (hasPending && !inFlightPollTimer) {
    inFlightPollTimer = setInterval(() => {
      if (!document.hidden) pollInflightBridgesFinality({ manual: false });
    }, 12000);
  } else if (!hasPending && inFlightPollTimer) {
    clearInterval(inFlightPollTimer);
    inFlightPollTimer = null;
  }
}

function upsertInflightBridge(record) {
  const incoming = sanitizeInflightBridgeRecord(record);
  if (!incoming) return null;

  const idx = inFlightBridges.findIndex((b) => b.id === incoming.id);
  if (idx >= 0) {
    const prev = inFlightBridges[idx];
    inFlightBridges[idx] = {
      ...prev,
      ...incoming,
      timestamp: prev.timestamp || incoming.timestamp,
      amountUsd: incoming.amountUsd > 0 ? incoming.amountUsd : prev.amountUsd,
      assetCount: incoming.assetCount > 0 ? incoming.assetCount : prev.assetCount,
      solanaDestination: incoming.solanaDestination || prev.solanaDestination,
      explorerUrl: incoming.explorerUrl || prev.explorerUrl,
      requestId: incoming.requestId || prev.requestId,
      jobId: incoming.jobId || prev.jobId,
      solanaTxHash: incoming.solanaTxHash || prev.solanaTxHash,
      requiresSolanaClaim: Boolean(prev.requiresSolanaClaim || incoming.requiresSolanaClaim),
      updatedAt: Date.now(),
    };
  } else {
    inFlightBridges.unshift(incoming);
  }
  saveInflightBridges();
  renderInflightBridgeBanner();
  ensureInflightPolling();
  return inFlightBridges[idx >= 0 ? idx : 0];
}

function dismissInflightBridge(id) {
  inFlightBridges = inFlightBridges.filter((b) => b.id !== id);
  saveInflightBridges();
  renderInflightBridgeBanner();
  ensureInflightPolling();
}

function dismissAllInflightBridges() {
  inFlightBridges = [];
  saveInflightBridges();
  renderInflightBridgeBanner();
  ensureInflightPolling();
}

function reconcileJobsIntoInflightBridges(jobs) {
  if (!Array.isArray(jobs) || !jobs.length) return;
  let changed = false;
  for (const job of jobs) {
    const legs = Array.isArray(job?.legs) ? job.legs : [];
    for (const leg of legs) {
      if (!isTrackableBridgeTxHash(leg?.evmTxHash)) continue;
      const id = `${String(leg.chain || '').toLowerCase()}:${String(leg.evmTxHash).trim().toLowerCase()}`;
      const existing = inFlightBridges.find((b) => b.id === id);
      if (!existing) continue;

      const updated = upsertInflightBridge({
        chain: leg.chain,
        chainName: leg.chainName || leg.chain,
        provider: leg.provider || job.bridgePreference || 'bridge',
        txHash: leg.evmTxHash,
        requestId: leg.requestId || '',
        jobId: job.jobId || '',
        solanaDestination: job.solanaDestination || '',
        outputAsset: job.outputAsset || 'USDC',
        amountUsd: safeNum(leg.estimatedNetUsd),
        assetCount: safeInt(leg.assetCount) || 1,
        explorerUrl: leg.explorerUrl || '',
        requiresSolanaClaim: Boolean(leg.requiresSolanaClaim),
        status: leg.status || 'relaying',
        statusText: leg.statusText || '',
        attestationStatus: leg.attestationStatus || '',
        solanaTxHash: leg.solanaTxHash || '',
      });
      if (updated) changed = true;
    }
  }
  if (changed) {
    renderInflightBridgeBanner();
    ensureInflightPolling();
  }
}

async function pollInflightBridgesFinality({ manual = false } = {}) {
  if (inFlightPollInProgress) return;
  const pending = inFlightBridges.filter(
    (b) => b.status !== 'landed' && b.status !== 'failed'
  );
  if (!pending.length) {
    ensureInflightPolling();
    return;
  }

  inFlightPollInProgress = true;
  let anyChanged = false;
  let anyLanded = false;

  try {
    const batchTargets = pending.slice(0, 12);
    const resp = await api('/api/bridge/status-batch', {
      method: 'POST',
      body: JSON.stringify({
        bridges: batchTargets.map((entry) => ({
          id: entry.id,
          chain: entry.chain,
          chainName: entry.chainName,
          txHash: entry.txHash,
          provider: entry.provider || undefined,
          requestId: entry.requestId || undefined,
          solanaDestination: entry.solanaDestination || undefined,
          status: entry.status,
        })),
      }),
    });
    const results = Array.isArray(resp?.results) ? resp.results : [];
    const byId = new Map(results.map((r) => [r.id, r]));

    for (const entry of batchTargets) {
      const next = byId.get(entry.id);
      if (!next) continue;
      if (next.status && next.status !== entry.status) {
        entry.status = next.status;
        anyChanged = true;
        if (next.status === 'landed') anyLanded = true;
      }
      if (next.attestationStatus && next.attestationStatus !== entry.attestationStatus) {
        entry.attestationStatus = next.attestationStatus;
        anyChanged = true;
      }
      if (next.requiresSolanaClaim && !entry.requiresSolanaClaim) {
        entry.requiresSolanaClaim = true;
        anyChanged = true;
      }
      if (next.solanaTxHash && isTrackableBridgeTxHash(next.solanaTxHash) && next.solanaTxHash !== entry.solanaTxHash) {
        entry.solanaTxHash = next.solanaTxHash;
        anyChanged = true;
      }
      if (next.statusText && next.statusText !== entry.statusText) {
        entry.statusText = String(next.statusText).slice(0, 180);
        anyChanged = true;
      }
      if (anyChanged) {
        entry.updatedAt = Date.now();
      }
    }

    if (anyChanged) {
      saveInflightBridges();
      renderInflightBridgeBanner();
    }
    if (anyLanded) {
      refreshSolanaBalance({ refresh: true });
      window.dispatchEvent(
        new CustomEvent('turgalium:solana-mutated', {
          detail: { address: document.getElementById('solanaDestInput')?.value?.trim() || '', reason: 'bridge_landed', ts: Date.now() },
        })
      );
    }
    if (manual) {
      showToast('Checked live bridge finality status.');
    }
  } catch {
    // non-fatal batch poll error
  } finally {
    inFlightPollInProgress = false;
    ensureInflightPolling();
  }
}

async function claimInflightBridgeOnSolana(entry, btnEl) {
  if (!entry) return;
  const solDest =
    entry.solanaDestination ||
    getVerifiedSolanaDestination() ||
    getConnectedSolanaAddress() ||
    '';
  if (!solDest) {
    showToast('Connect your Solana wallet to claim this bridge transfer.');
    openWalletModal('solana');
    return;
  }
  const syntheticJob = {
    jobId: entry.jobId || '',
    solanaDestination: solDest,
    outputAsset: entry.outputAsset || 'USDC',
  };
  const syntheticLeg = {
    chain: entry.chain,
    chainName: entry.chainName,
    provider: entry.provider,
    evmTxHash: entry.txHash,
    estimatedNetUsd: entry.amountUsd,
    status: entry.status,
    requiresSolanaClaim: true,
  };
  await claimCctpLegOnSolana(syntheticJob, syntheticLeg, btnEl);
  if (btnEl && !btnEl.disabled) {
    btnEl.textContent = 'Claim on Solana';
  }
}

function getInflightStatusMeta(entry) {
  if (entry.status === 'landed') {
    return { label: 'Settled', cls: 'is-settled', icon: 'check-circle' };
  }
  if (entry.status === 'attested' || entry.attestationStatus === 'complete') {
    return { label: 'Ready to Claim', cls: 'is-ready', icon: 'shield-check' };
  }
  if (entry.status === 'failed') {
    return { label: 'Attention', cls: 'is-failed', icon: 'alert-triangle' };
  }
  if (entry.status === 'confirming') {
    return { label: 'Confirming', cls: 'is-pending', icon: 'clock' };
  }
  return { label: 'In Flight', cls: 'is-pending', icon: 'activity-dot' };
}

function renderInflightBridgeBanner() {
  syncReceiptButton();
  const banner = document.getElementById('inflightBridgeBanner');
  const sitePill = document.getElementById('inflightSitePill');
  const siteVisible = !document.getElementById('siteShell')?.classList.contains('hidden');

  const now = Date.now();
  const activeEntries = inFlightBridges.filter(
    (b) => b && now - safeNum(b.timestamp) < INFLIGHT_BRIDGE_MAX_AGE_MS
  );

  if (banner) {
    if (!activeEntries.length) {
      banner.classList.add('hidden');
      banner.replaceChildren();
    } else {
      banner.classList.remove('hidden');
      banner.replaceChildren();

      const header = document.createElement('div');
      header.className = 'inflight-head';

      const titleGroup = document.createElement('div');
      titleGroup.className = 'inflight-title-group';
      const dot = document.createElement('span');
      const hasPending = activeEntries.some((e) => e.status !== 'landed' && e.status !== 'failed');
      dot.className = `inflight-live-dot${hasPending ? '' : ' is-idle'}`;
      const titleStrong = document.createElement('strong');
      titleStrong.textContent =
        activeEntries.length === 1
          ? 'In-Flight Bridge Transfer'
          : `In-Flight Bridge Transfers (${activeEntries.length})`;
      const subtitle = document.createElement('span');
      subtitle.className = 'muted-xs';
      subtitle.textContent = 'Restored locally · <24h window';
      titleGroup.append(dot, titleStrong, subtitle);

      const headActions = document.createElement('div');
      headActions.className = 'inflight-head-actions';
      if (hasPending) {
        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'text-action';
        refreshBtn.textContent = 'Refresh';
        refreshBtn.addEventListener('click', () => pollInflightBridgesFinality({ manual: true }));
        headActions.append(refreshBtn);
      }
      if (activeEntries.length > 1) {
        const dismissAllBtn = document.createElement('button');
        dismissAllBtn.type = 'button';
        dismissAllBtn.className = 'text-action muted';
        dismissAllBtn.textContent = 'Dismiss all';
        dismissAllBtn.addEventListener('click', dismissAllInflightBridges);
        headActions.append(dismissAllBtn);
      }
      header.append(titleGroup, headActions);

      const list = document.createElement('div');
      list.className = 'inflight-rows';

      for (const entry of activeEntries) {
        const meta = getInflightStatusMeta(entry);
        const row = document.createElement('div');
        row.className = 'inflight-row';
        row.dataset.inflightId = entry.id;

        const left = document.createElement('div');
        left.className = 'inflight-row-left';

        const logo = document.createElement('img');
        logo.src = getChainLogoPath(entry.chain);
        logo.alt = '';
        logo.width = 16;
        logo.height = 16;
        logo.className = `chain-logo-xs${needsDarkLogoBacking(entry.chain) ? ' logo-dark-backing' : ''}`;

        const info = document.createElement('div');
        info.className = 'inflight-row-info';

        const topLine = document.createElement('div');
        topLine.className = 'inflight-row-top';
        const chainSpan = document.createElement('strong');
        chainSpan.textContent = entry.chainName;
        const provPill = document.createElement('span');
        provPill.className = 'inflight-provider-pill';
        provPill.textContent = normalizeBridgeProviderLabel(entry.provider);
        const amtSpan = document.createElement('span');
        amtSpan.className = 'mono inflight-amount';
        amtSpan.textContent =
          entry.amountUsd > 0
            ? `+$${entry.amountUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${entry.outputAsset}`
            : `→ Solana ${entry.outputAsset}`;
        const ageSpan = document.createElement('span');
        ageSpan.className = 'muted-xs';
        ageSpan.textContent = formatRelativeAgeShort(entry.timestamp);
        topLine.append(chainSpan, provPill, amtSpan, ageSpan);

        const subLine = document.createElement('div');
        subLine.className = 'inflight-row-sub';
        const statusPill = document.createElement('span');
        statusPill.className = `inflight-status-pill ${meta.cls}`;
        statusPill.innerHTML = uiIcon(meta.icon, 11);
        statusPill.appendChild(document.createTextNode(meta.label));
        subLine.append(statusPill);

        const detailText = document.createElement('span');
        detailText.className = 'inflight-detail-text';
        detailText.textContent =
          entry.statusText ||
          (entry.status === 'landed'
            ? `Arrived on Solana (${entry.outputAsset})`
            : `Tracking ${normalizeBridgeProviderLabel(entry.provider)} finality to Solana`);
        subLine.append(detailText);

        const srcUrl = safeExplorerTxUrl(entry.explorerUrl, entry.txHash);
        if (srcUrl) {
          const a = document.createElement('a');
          a.className = 'explorer-link mono';
          a.href = srcUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = 'Tx ↗';
          subLine.append(a);
        }
        const solUrl = safeExplorerTxUrl('https://solscan.io', entry.solanaTxHash);
        if (solUrl) {
          const a = document.createElement('a');
          a.className = 'explorer-link mono';
          a.href = solUrl;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = 'Solscan ↗';
          subLine.append(a);
        }

        info.append(topLine, subLine);
        left.append(logo, info);

        const right = document.createElement('div');
        right.className = 'inflight-row-actions';

        const canClaim =
          (isCctpBridgeEntry(entry) ||
            entry.status === 'attested' ||
            entry.attestationStatus === 'complete') &&
          !entry.solanaTxHash &&
          entry.status !== 'landed';

        if (canClaim) {
          const claimBtn = document.createElement('button');
          claimBtn.type = 'button';
          claimBtn.className = 'btn-pill-dark inflight-claim-btn';
          claimBtn.textContent = 'Claim on Solana';
          claimBtn.addEventListener('click', () => claimInflightBridgeOnSolana(entry, claimBtn));
          right.append(claimBtn);
        } else if (entry.status === 'landed') {
          const receiptBtn = document.createElement('button');
          receiptBtn.type = 'button';
          receiptBtn.className = 'btn-outline-sm inflight-mini-btn';
          receiptBtn.textContent = 'Receipt';
          receiptBtn.addEventListener('click', () => {
            openReceiptModal(buildReceiptDataFromBridges([entry]));
          });
          right.append(receiptBtn);
        }

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'inflight-dismiss-btn';
        dismissBtn.setAttribute('aria-label', `Dismiss ${entry.chainName} bridge tracker`);
        dismissBtn.title = 'Dismiss';
        dismissBtn.innerHTML = uiIcon('x', 13);
        dismissBtn.addEventListener('click', () => dismissInflightBridge(entry.id));
        right.append(dismissBtn);

        row.append(left, right);
        list.append(row);
      }

      banner.append(header, list);
    }
  }

  // Compact porcelain pill on the landing page when restored transfers exist
  if (sitePill) {
    if (!siteVisible || !activeEntries.length) {
      sitePill.classList.add('hidden');
      sitePill.replaceChildren();
    } else {
      const lead = activeEntries[0];
      const meta = getInflightStatusMeta(lead);
      sitePill.classList.remove('hidden');
      sitePill.replaceChildren();

      const dot = document.createElement('span');
      dot.className = `inflight-live-dot${lead.status === 'landed' ? ' is-idle' : ''}`;

      const textWrap = document.createElement('div');
      textWrap.className = 'inflight-site-pill-copy';
      const label = document.createElement('strong');
      label.textContent =
        activeEntries.length === 1
          ? `${lead.chainName} · ${normalizeBridgeProviderLabel(lead.provider)} (${meta.label})`
          : `${activeEntries.length} in-flight bridges · ${meta.label}`;
      textWrap.append(label);

      const actionBtn = document.createElement('button');
      actionBtn.type = 'button';
      actionBtn.className = 'btn-pill-dark inflight-claim-btn';
      const needsClaim =
        (isCctpBridgeEntry(lead) ||
          lead.status === 'attested' ||
          lead.attestationStatus === 'complete') &&
        !lead.solanaTxHash &&
        lead.status !== 'landed';
      if (needsClaim) {
        actionBtn.textContent = 'Claim on Solana';
        actionBtn.addEventListener('click', () => {
          openApp('activity');
          claimInflightBridgeOnSolana(lead, actionBtn);
        });
      } else {
        actionBtn.textContent = 'Track';
        actionBtn.addEventListener('click', () => openApp('activity'));
      }

      const dismissBtn = document.createElement('button');
      dismissBtn.type = 'button';
      dismissBtn.className = 'inflight-dismiss-btn';
      dismissBtn.setAttribute('aria-label', 'Dismiss in-flight bridge notice');
      dismissBtn.innerHTML = uiIcon('x', 13);
      dismissBtn.addEventListener('click', dismissAllInflightBridges);

      sitePill.append(dot, textWrap, actionBtn, dismissBtn);
    }
  }
}

function initInflightBridgeTracker() {
  loadInflightBridges();
  renderInflightBridgeBanner();
  if (inFlightBridges.some((b) => b.status !== 'landed' && b.status !== 'failed')) {
    ensureInflightPolling();
    pollInflightBridgesFinality({ manual: false });
  }
}

// =====================================================================
// SHAREABLE SWEEP RECEIPT
// Privacy-safe by default: NEVER includes wallet addresses unless the
// user explicitly toggles "Include truncated address".
// =====================================================================
function buildReceiptDataFromBridges(bridges) {
  const list = Array.isArray(bridges) ? bridges : [];
  const chains = Array.from(new Set(list.map((b) => b.chainName || b.chain).filter(Boolean)));
  const providers = Array.from(
    new Set(list.map((b) => normalizeBridgeProviderLabel(b.provider)).filter(Boolean))
  );
  const netUsd = list.reduce((sum, b) => sum + safeNum(b.amountUsd), 0);
  const assetCount = list.reduce((sum, b) => sum + Math.max(1, safeInt(b.assetCount) || 1), 0);
  const outAsset = list[0]?.outputAsset || outputAsset || 'USDC';
  const solDest = list.find((b) => b.solanaDestination)?.solanaDestination || '';
  return {
    assetCount: Math.max(1, assetCount),
    chainCount: Math.max(1, chains.length),
    chainNames: chains,
    netUsd,
    outputAsset: outAsset,
    providerLabel: providers.slice(0, 2).join(' + ') || 'Auto Route',
    solanaDestination: solDest,
    timestamp: list[0]?.timestamp || Date.now(),
    isPreview: false,
  };
}

function buildReceiptData(source = null) {
  if (source && typeof source === 'object' && typeof source.assetCount === 'number' && !source.legs) {
    return source;
  }

  const job =
    (source && Array.isArray(source.legs) ? source : null) ||
    backgroundJobs.find(
      (j) =>
        Array.isArray(j.legs) &&
        j.legs.some((l) => l.status === 'landed' || l.status === 'attested')
    ) ||
    backgroundJobs[0] ||
    null;

  if (job && Array.isArray(job.legs) && job.legs.length) {
    const legs = job.legs;
    const chains = Array.from(new Set(legs.map((l) => l.chainName || l.chain).filter(Boolean)));
    const providers = Array.from(
      new Set(
        legs
          .map((l) => normalizeBridgeProviderLabel(l.provider || job.bridgePreference))
          .filter(Boolean)
      )
    );
    const assetCount = legs.reduce((sum, l) => sum + Math.max(1, safeInt(l.assetCount) || 1), 0);
    const netUsd = legs.reduce((sum, l) => sum + safeNum(l.estimatedNetUsd), 0);
    return {
      assetCount: Math.max(1, assetCount),
      chainCount: Math.max(1, chains.length),
      chainNames: chains,
      netUsd,
      outputAsset: String(job.outputAsset || outputAsset || 'USDC').toUpperCase() === 'SOL' ? 'SOL' : 'USDC',
      providerLabel: providers.slice(0, 2).join(' + ') || 'Auto Route',
      solanaDestination: String(job.solanaDestination || '').trim(),
      timestamp: safeNum(job.updatedAt) || safeNum(job.createdAt) || Date.now(),
      isPreview: false,
    };
  }

  if (inFlightBridges.length) {
    return buildReceiptDataFromBridges(inFlightBridges);
  }

  if (currentPlan && Array.isArray(currentPlan.legs) && currentPlan.legs.length) {
    const legs = currentPlan.legs;
    const chains = Array.from(new Set(legs.map((l) => l.chainName || l.chain).filter(Boolean)));
    const assetCount = legs.reduce(
      (sum, l) => sum + safeInt(l.defiExits) + safeInt(l.swaps) + safeInt(l.burns),
      0
    );
    const netUsd = getEffectivePlanFinancials().effectiveNetUsdc;
    const pref = getActiveBridgePreference();
    return {
      assetCount: Math.max(1, assetCount),
      chainCount: Math.max(1, chains.length),
      chainNames: chains,
      netUsd,
      outputAsset: outputAsset || 'USDC',
      providerLabel: pref === 'auto' ? 'Best Route' : normalizeBridgeProviderLabel(pref),
      solanaDestination: getVerifiedSolanaDestination() || getConnectedSolanaAddress() || '',
      timestamp: Date.now(),
      isPreview: true,
    };
  }

  return {
    assetCount: 0,
    chainCount: 0,
    chainNames: [],
    netUsd: 0,
    outputAsset: outputAsset || 'USDC',
    providerLabel: 'Multi-Bridge',
    solanaDestination: getVerifiedSolanaDestination() || getConnectedSolanaAddress() || '',
    timestamp: Date.now(),
    isPreview: true,
  };
}

function receiptLabels(data) {
  const assets = safeInt(data?.assetCount);
  const chains = safeInt(data?.chainCount);
  const usdStr = safeNum(data?.netUsd).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const assetWord = assets === 1 ? 'asset' : 'assets';
  const chainWord = chains === 1 ? 'chain' : 'chains';
  const out = data?.outputAsset === 'SOL' ? 'SOL' : 'USDC';
  return {
    title: data?.isPreview ? 'Plan preview' : 'Sweep receipt',
    amount: `$${usdStr}`,
    output: `${out} on Solana`,
    scope: `${assets} ${assetWord} across ${chains} ${chainWord}`,
  };
}

function formatReceiptSummaryText(data, includeTruncatedAddr = false) {
  const { title, amount, output, scope } = receiptLabels(data);
  const dest = includeTruncatedAddr && data?.solanaDestination ? ` · ${shortAddr(data.solanaDestination)}` : '';
  return `Turgalium ${title.toLowerCase()} · ${scope} · Estimated value ${amount} in ${output} · 0% protocol fee${dest}`;
}

function drawReceiptCardCanvas(canvas, data, includeTruncatedAddr = false) {
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const W = 1200;
  const H = 630;
  canvas.width = W;
  canvas.height = H;

  const { title, amount, output, scope } = receiptLabels(data);
  const ivory = '#f4f4f2';
  const silver = '#bdc0c3';
  const gold = '#e7c179';
  const text = (label, x, y, size, weight, color, width, align = 'left') => {
    ctx.font = `${weight} ${size}px "DM Sans", sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(label, x, y, width);
  };
  const surface = ctx.createLinearGradient(0, H, W, 0);
  surface.addColorStop(0, '#0a0b0d');
  surface.addColorStop(0.7, '#191b1d');
  surface.addColorStop(1, '#29251d');
  ctx.fillStyle = surface;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = gold;
  ctx.fillRect(0, 0, 10, H);
  const mark = document.querySelector('.brand-logo-img');
  const hasMark = mark?.complete && mark.naturalWidth > 0;
  if (hasMark) ctx.drawImage(mark, 66, 54, 64, 64);
  text('Turgalium', hasMark ? 146 : 66, 101, 46, 700, ivory, 480);
  text(title, W - 66, 101, 38, 600, gold, 450, 'right');
  ctx.fillStyle = '#ffffff35';
  ctx.fillRect(66, 163, W - 132, 2);
  ctx.fillRect(66, 475, W - 132, 2);

  text(`Estimated value · ${output}`, 66, 240, 36, 500, silver, W - 132);
  text(amount, 60, 358, 114, 700, ivory, W - 126);
  text(scope, 66, 427, 36, 500, silver, W - 132);
  const date = new Date(data.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const address = includeTruncatedAddr && data.solanaDestination ? ` · ${shortAddr(data.solanaDestination)}` : '';
  text(`${date}${address}`, 66, 565, 33, 500, silver, 640);
  text('0% protocol fee', W - 66, 565, 33, 600, gold, 400, 'right');
}

function renderActiveReceiptCard() {
  if (!activeReceiptData) return;
  const includeToggle = document.getElementById('receiptIncludeAddrToggle');
  const privacyStatus = document.getElementById('receiptPrivacyStatus');
  const summaryBox = document.getElementById('receiptSummaryPreview');
  const canvas = document.getElementById('receiptCardCanvas');

  const canIncludeAddr = Boolean(activeReceiptData.solanaDestination);
  if (includeToggle) {
    includeToggle.disabled = !canIncludeAddr;
    if (!canIncludeAddr) includeToggle.checked = false;
  }
  const includeTruncated = Boolean(includeToggle?.checked && canIncludeAddr);

  if (privacyStatus) {
    privacyStatus.textContent = includeTruncated
      ? `Showing truncated Solana destination (${shortAddr(activeReceiptData.solanaDestination)})`
      : 'No wallet addresses included';
  }

  const summary = formatReceiptSummaryText(activeReceiptData, includeTruncated);
  if (summaryBox) {
    summaryBox.textContent = summary;
  }
  drawReceiptCardCanvas(canvas, activeReceiptData, includeTruncated);
}

function openReceiptModal(source = null) {
  const backdrop = document.getElementById('receiptModalBackdrop');
  if (!backdrop) return;
  activeReceiptData = buildReceiptData(source);
  const includeToggle = document.getElementById('receiptIncludeAddrToggle');
  if (includeToggle) includeToggle.checked = false; // Privacy-safe default!
  document.getElementById('receiptModalTitle').textContent = receiptLabels(activeReceiptData).title;
  document.getElementById('receiptTextVersion').open = false;
  renderActiveReceiptCard();
  setOverlayVisible(backdrop, true);
}

function closeReceiptModal() {
  setOverlayVisible(document.getElementById('receiptModalBackdrop'), false);
}

function downloadReceiptPng() {
  const canvas = document.getElementById('receiptCardCanvas');
  if (!canvas) return;
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `turgalium-${activeReceiptData?.isPreview ? 'plan-preview' : 'sweep-receipt'}-${stamp}.png`;
  const triggerUrl = (url, revoke = false) => {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (revoke) setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('Downloaded sweep receipt PNG.');
  };

  if (typeof canvas.toBlob === 'function') {
    canvas.toBlob((blob) => {
      if (blob) {
        triggerUrl(URL.createObjectURL(blob), true);
      } else {
        triggerUrl(canvas.toDataURL('image/png'), false);
      }
    }, 'image/png');
  } else {
    triggerUrl(canvas.toDataURL('image/png'), false);
  }
}

async function copyReceiptSummary() {
  if (!activeReceiptData) return;
  const includeTruncated = Boolean(document.getElementById('receiptIncludeAddrToggle')?.checked);
  const summary = formatReceiptSummaryText(activeReceiptData, includeTruncated);
  try {
    await navigator.clipboard.writeText(summary);
    showToast('Copied sweep receipt summary.');
  } catch {
    showToast('Could not copy summary to clipboard.');
  }
}

function shareReceiptOnX() {
  if (!activeReceiptData) return;
  const includeTruncated = Boolean(document.getElementById('receiptIncludeAddrToggle')?.checked);
  const summary = formatReceiptSummaryText(activeReceiptData, includeTruncated);
  const intentUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(summary)}`;
  window.open(intentUrl, '_blank', 'noopener,noreferrer');
}

// =====================================================================
// PWA SERVICE WORKER REGISTRATION (HTTPS or localhost only, silent fail)
// =====================================================================
function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  const proto = window.location?.protocol || '';
  const host = window.location?.hostname || '';
  const isSecureOrLocal =
    proto === 'https:' || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (!isSecureOrLocal) return;

  const registerNow = () => {
    try {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    } catch {
      // ignore service worker registration errors
    }
  };

  if (document.readyState === 'complete') {
    registerNow();
  } else {
    window.addEventListener('load', registerNow, { once: true });
  }
}

// =====================================================================
// WAVE 21: ZERO-KEY AI LAUNCHPAD & NON-CUSTODIAL REVIEW-LINK HANDOFF
// =====================================================================
function getTurgaliumPublicOrigin() {
  const origin = typeof window !== 'undefined' ? window.location?.origin || '' : '';
  return origin && origin !== 'null' ? origin.replace(/\/$/, '') : 'https://turgalium.vercel.app';
}

function aiSourceFamily(wallet) {
  const preferred = document.getElementById('aiMoveFamily').value;
  if (/^0x[0-9a-f]{64}$/i.test(wallet) && !preferred) return null;
  return detectAddressFamily(wallet, preferred);
}

function buildZeroKeyAgentPrompt() {
  const origin = getTurgaliumPublicOrigin();
  const walletVal = document.getElementById('aiWalletInput')?.value.trim() || '<MY_PUBLIC_WALLET_ADDRESS>';
  const solDestVal = document.getElementById('aiSolDestInput')?.value.trim() || '';
  const family = aiSourceFamily(walletVal);
  const destClause = solDestVal
    ? `Target Solana destination: ${solDestVal} (receive ${zeroKeyAiOutput}).`
    : `Receive ${zeroKeyAiOutput} on Solana.`;
  const toolHint =
    zeroKeyAiAgent === 'Claude' || zeroKeyAiAgent === 'Cursor / OpenClaw'
      ? `Connect via Turgalium MCP (${origin}/mcp or \`npx turgalium-mcp\`) or REST API (${origin}/openapi.json).`
      : `Use Turgalium's public OpenAPI (${origin}/openapi.json) or live endpoints at ${origin}.`;

  return [
    `Use Turgalium (0% protocol fee, MIT open-source) to audit my public wallet across 30 chains and prepare a sweep to Solana.`,
    toolHint,
    `Public source wallet: ${walletVal}${family ? ' (family: ' + family + ')' : ''}`,
    destClause,
    `Steps:`,
    `1. Scan & hydrate my public address via POST /api/workspace/hydrate (or turgalium_scan_wallets) to identify DeFi deposits, liquid tokens, profitable dust, and traps to skip.`,
    `2. Summarize the highest-net bridge route and any free Solana ATA rent or SPL dust I can reclaim.`,
    `3. Call POST /api/agent/review-link (or turgalium_build_review_link) and return the clickable Turgalium Review & Sign Link so I can inspect and sign locally in my own wallet.`,
    `Security rule: NEVER ask me for a private key, seed phrase, or wallet signature.`,
  ].join('\n');
}

function buildLocalZeroKeyReviewUrl() {
  const origin = getTurgaliumPublicOrigin();
  const walletVal = document.getElementById('aiWalletInput')?.value.trim() || '';
  const solDestVal = document.getElementById('aiSolDestInput')?.value.trim() || '';
  const u = new URL('/', origin);
  u.searchParams.set('view', 'scanner');
  if (walletVal) {
    const fam = aiSourceFamily(walletVal);
    if (fam) u.searchParams.set('family', fam);
    u.searchParams.set('wallet', walletVal);
  }
  if (solDestVal && isValidSolanaBase58(solDestVal)) {
    u.searchParams.set('dest', solDestVal);
  }
  if (zeroKeyAiOutput === 'SOL') {
    u.searchParams.set('output', 'SOL');
  }
  u.searchParams.set('agent', zeroKeyAiAgent);
  return u.toString();
}

function renderZeroKeyAiPrompt() {
  const origin = getTurgaliumPublicOrigin();
  const openApiEl = document.getElementById('aiOpenApiUrl');
  const mcpUrlEl = document.getElementById('aiMcpUrl');
  const reviewApiEl = document.getElementById('aiReviewApiUrl');
  if (openApiEl) openApiEl.textContent = `${origin}/openapi.json`;
  if (mcpUrlEl) mcpUrlEl.textContent = `${origin}/mcp`;
  if (reviewApiEl) reviewApiEl.textContent = `POST ${origin}/api/agent/review-link`;

  const walletIn = document.getElementById('aiWalletInput');
  const solIn = document.getElementById('aiSolDestInput');
  const wallet = walletIn.value.trim();
  const destination = solIn.value.trim();
  const isMove = /^0x[0-9a-f]{64}$/i.test(wallet);
  document.getElementById('aiMoveField').classList.toggle('hidden', !isMove);
  // Keep invalid addresses and ambiguous 64-hex strings out of assistant URLs.
  const invalidSource = Boolean(wallet && !aiSourceFamily(wallet) && !isValidSolanaBase58(wallet));
  const invalidDest = Boolean(destination && !isValidSolanaBase58(destination));
  walletIn.setAttribute('aria-invalid', String(invalidSource));
  solIn.setAttribute('aria-invalid', String(invalidDest));
  const error = invalidSource
    ? (isMove ? 'Choose Aptos or Sui for this public address.' : 'Check the public wallet address.')
    : invalidDest ? 'Check the Solana address or leave it blank.' : '';
  document.getElementById('aiInputError').textContent = error;
  const prompt = error ? '' : buildZeroKeyAgentPrompt();
  const box = document.getElementById('aiPromptPreview');
  box.textContent = prompt;
  document.getElementById('copyAiReviewLinkBtn').disabled = Boolean(error);
  document.getElementById('copyAiPromptBtn').disabled = Boolean(error);
  document.querySelectorAll('[data-ai-output]').forEach((button) => {
    const active = button.dataset.aiOutput === zeroKeyAiOutput;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  document.getElementById('aiDestinationLabel').textContent = destination
    ? 'Receive ' + zeroKeyAiOutput + ' · ' + shortAddr(destination)
    : 'Receive ' + zeroKeyAiOutput + ' on Solana';
  const canLaunch = zeroKeyAiAgent === 'ChatGPT' || zeroKeyAiAgent === 'Claude';
  const copy = document.getElementById('copyAiPromptBtn');
  copy.classList.toggle('hidden', canLaunch && box.classList.contains('hidden'));
  copy.classList.toggle('btn-pill-dark', !canLaunch);
  copy.classList.toggle('btn-outline-dark', canLaunch);

  for (const [id, agent, url] of [
    ['openChatGptBtn', 'ChatGPT', 'https://chatgpt.com/?q='],
    ['openClaudeBtn', 'Claude', 'https://claude.ai/new?q='],
  ]) {
    const link = document.getElementById(id);
    link.classList.toggle('hidden', zeroKeyAiAgent !== agent || Boolean(error));
    link.setAttribute('aria-disabled', String(Boolean(error)));
    if (error) link.removeAttribute('href');
    else link.href = url + encodeURIComponent(prompt);
  }
}

function syncZeroKeyAiFromAppState() {
  const walletIn = document.getElementById('aiWalletInput');
  const solIn = document.getElementById('aiSolDestInput');
  if (!aiOverrides.has('wallet')) {
    walletIn.value = document.getElementById('appEvmInput').value.trim();
    document.getElementById('aiMoveFamily').value = selectedMoveFamily;
  }
  if (!aiOverrides.has('destination')) {
    const next = document.getElementById('solanaDestInput').value.trim();
    if (next && next !== solIn.value) document.getElementById('aiDestination').open = true;
    solIn.value = next;
  }
  if (!aiOverrides.has('output')) zeroKeyAiOutput = outputAsset;
  renderZeroKeyAiPrompt();
}

function initZeroKeyAiLaunchpad() {
  if (zeroKeyAiInitialized) return;
  zeroKeyAiInitialized = true;

  document.getElementById('aiAssistant').addEventListener('change', (event) => {
    zeroKeyAiAgent = event.currentTarget.value;
    renderZeroKeyAiPrompt();
  });

  document.querySelectorAll('.ai-out-btn[data-ai-output]').forEach((btn) => {
    btn.addEventListener('click', () => {
      aiOverrides.add('output');
      zeroKeyAiOutput = btn.dataset.aiOutput === 'SOL' ? 'SOL' : 'USDC';
      renderZeroKeyAiPrompt();
    });
  });

  document.getElementById('aiWalletInput').addEventListener('input', () => {
    aiOverrides.add('wallet');
    document.getElementById('aiMoveFamily').value = '';
    renderZeroKeyAiPrompt();
  });
  document.getElementById('aiMoveFamily').addEventListener('change', () => {
    aiOverrides.add('wallet');
    renderZeroKeyAiPrompt();
  });
  document.getElementById('aiSolDestInput').addEventListener('input', () => {
    aiOverrides.add('destination');
    renderZeroKeyAiPrompt();
  });

  document.getElementById('previewAiPromptBtn')?.addEventListener('click', (event) => {
    const closed = document.getElementById('aiPromptPreview').classList.toggle('hidden');
    event.currentTarget.setAttribute('aria-expanded', String(!closed));
    event.currentTarget.textContent = closed ? 'Review prompt' : 'Hide prompt';
    document.getElementById('copyAiReviewLinkBtn').classList.toggle('hidden', closed);
    renderZeroKeyAiPrompt();
  });
  document.getElementById('copyAiPromptBtn')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(buildZeroKeyAgentPrompt());
      showToast('Prompt copied.');
    } catch {
      showToast('Open the prompt and copy it manually.');
    }
  });

  document.getElementById('copyAiReviewLinkBtn')?.addEventListener('click', async () => {
    const walletVal = document.getElementById('aiWalletInput')?.value.trim() || '';
    if (!walletVal) {
      showToast('Enter a public wallet address first to generate a Review & Sign Link.');
      document.getElementById('aiWalletInput')?.focus();
      return;
    }
    const solDestVal = document.getElementById('aiSolDestInput')?.value.trim() || '';
    try {
      const res = await api('/api/agent/review-link', {
        method: 'POST',
        body: JSON.stringify({
          wallet: walletVal,
          family: aiSourceFamily(walletVal) || undefined,
          solanaDestination: solDestVal || undefined,
          outputAsset: zeroKeyAiOutput,
          agentName: zeroKeyAiAgent,
        }),
      });
      const url = res?.reviewUrl || buildLocalZeroKeyReviewUrl();
      try {
        await navigator.clipboard.writeText(url);
        showToast('Review link copied.');
      } catch {
        showToast('Clipboard unavailable. Allow clipboard access and try again.');
      }
    } catch (err) {
      showToast(err?.message || 'Enter a valid public wallet address.');
    }
  });

  document.querySelectorAll('[data-copy-el]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const targetId = btn.dataset.copyEl;
      const text = document.getElementById(targetId)?.textContent?.trim() || '';
      if (!text) return;
      await navigator.clipboard?.writeText(text).catch(() => {});
      showToast('Copied to clipboard.');
    });
  });

  renderZeroKeyAiPrompt();
}

function renderAgentHandoffBanner({ agentName, wallet, note }) {
  const host = document.getElementById('agentHandoffBanner');
  if (!host) return;
  const safeAgent = escapeHtml(agentName || 'AI Agent');
  const safeWallet = escapeHtml(shortAddr(wallet || ''));
  const safeNote = note ? escapeHtml(note) : 'Review the assets and sign in your wallet.';
  host.innerHTML = `
    <div class="agent-handoff-main">
      <span class="agent-handoff-pill">Prepared via ${safeAgent}</span>
      <div class="agent-handoff-copy">
        <strong>Non-custodial review for ${safeWallet}</strong>
        <span>${safeNote}</span>
      </div>
    </div>
    <button type="button" class="btn-outline-sm" id="dismissAgentHandoffBtn">Dismiss</button>
  `;
  host.classList.remove('hidden');
  document.getElementById('dismissAgentHandoffBtn')?.addEventListener('click', dismissAgentHandoff);
}

function hydrateFromReviewLink() {
  if (typeof window === 'undefined') return;
  const hashView = parseHashView(window.location?.hash || '');
  if (!window.location?.search) {
    if (hashView) {
      openApp(hashView, { source: 'hash-boot', replaceHistory: true });
    }
    return;
  }
  let params;
  try {
    params = new URLSearchParams(window.location.search);
  } catch {
    return;
  }
  const viewParam = (params.get('view') || '').trim().toLowerCase();
  const rawWallet = (params.get('wallet') || '').trim();
  const rawFamily = (params.get('family') || '').trim().toLowerCase();
  const rawDest = (params.get('dest') || '').trim();
  const rawOutput = (params.get('output') || '').trim().toUpperCase();
  const rawAgent = (params.get('agent') || '').trim().slice(0, 40);
  const rawNote = (params.get('note') || '').trim().slice(0, 160);

  if (viewParam === 'portfolio' || viewParam === 'simulator' || viewParam === 'portfolio-simulator') {
    const rawPrincipal = Number(params.get('principal') || params.get('principalUsd') || 0);
    openApp('portfolio', {
      principalUsd: Number.isFinite(rawPrincipal) && rawPrincipal >= 100 ? rawPrincipal : undefined,
      source: 'query-param',
      replaceHistory: true,
      preserveCurrentUrl: true,
    });
    return;
  }

  if (viewParam === 'sol-yield') {
    openApp('sol-yield', {
      source: 'query-param',
      replaceHistory: true,
      preserveCurrentUrl: true,
    });
    return;
  }

  const picker = document.getElementById('aiAssistant');
  const requested = [...picker.options].find((opt) => opt.value.toLowerCase() === rawAgent.toLowerCase());
  if (requested) picker.value = zeroKeyAiAgent = requested.value;
  const moveFamily = rawFamily === 'sui' || rawFamily === 'aptos' ? rawFamily : '';
  if (viewParam === 'ai') {
    if (rawWallet) {
      aiOverrides.add('wallet');
      document.getElementById('aiWalletInput').value = rawWallet;
      document.getElementById('aiMoveFamily').value = moveFamily;
    }
    if (rawDest && isValidSolanaBase58(rawDest)) {
      aiOverrides.add('destination');
      document.getElementById('aiSolDestInput').value = rawDest;
      document.getElementById('aiDestination').open = true;
    }
    if (rawOutput === 'SOL' || rawOutput === 'USDC') {
      aiOverrides.add('output');
      zeroKeyAiOutput = rawOutput;
    }
    openApp('ai', {
      source: 'query-param',
      replaceHistory: true,
      preserveCurrentUrl: true,
    });
    renderZeroKeyAiPrompt();
    return;
  }

  if (!rawWallet) {
    if (hashView) {
      openApp(hashView, { source: 'hash-boot', replaceHistory: true });
    }
    return;
  }
  const detectedFam = detectAddressFamily(rawWallet, rawFamily || undefined);
  if (!detectedFam) return;

  if (rawOutput === 'SOL' || rawOutput === 'USDC') {
    outputAsset = rawOutput;
    syncOutputSelection();
  }
  if (rawDest && isValidSolanaBase58(rawDest)) {
    const destInput = document.getElementById('solanaDestInput');
    if (destInput) destInput.value = rawDest;
    syncDestinationUiState();
  }

  activeFamily = detectedFam;
  selectedMoveFamily = moveFamily;
  updateFamilyChrome();
  document.getElementById('appEvmInput').value = rawWallet;
  document.getElementById('heroWalletInput').value = rawWallet;
  openApp('scanner', { replaceHistory: true, preserveCurrentUrl: true });
  renderAgentHandoffBanner({
    agentName: rawAgent || 'AI Agent',
    wallet: rawWallet,
    note: rawNote,
  });
  runScan({ address: rawWallet, family: detectedFam, autoOpen: false });
}
