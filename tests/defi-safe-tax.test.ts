import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { keccak_256 } from '@noble/hashes/sha3';
import {
  DEFI_SELECTORS,
  MORPHO_BLUE_SINGLETONS,
  pad32Hex,
  probeExpandedDefiContracts,
} from '../src/defi/extractors.js';
import {
  buildSafeTransactionBatch,
  buildSafeTransactionBatchFromPrepared,
  computeSafeBatchChecksum,
  MAX_SAFE_BATCH_TRANSACTIONS,
  normalizeSafeAddress,
  normalizeSafeCalldata,
  normalizeSafeChainId,
  normalizeSafeValueWei,
  SAFE_TX_BUILDER_VERSION,
} from '../src/execution/safe-batch.js';
import {
  buildTaxEventsFromScannedAssets,
  escapeCsvCell,
  generateTaxCsvExport,
  MAX_TAX_EXPORT_EVENTS,
  neutralizeCsvFormula,
} from '../src/execution/tax-export.js';
import { prepareChainBatchExecution } from '../src/execution/tx-builder.js';
import { EVM_CHAINS } from '../src/scanner/chains.js';
import { scanPresetWallet } from '../src/scanner/classifier.js';
import { createTurgaliumServer } from '../src/server/app.js';

const USER_EVM = '0x71C7656EC7ab88b098defB751B7401B5f6d8976F';
const SAFE_EVM = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const USER_SOL = 'AK9CKqppArTVRrmd4rQKzvjcmNUHnx5LBFx1HXoYaz2n';
const USDC_ETH = EVM_CHAINS.ethereum.usdcAddress;
const ATTACKER = '0x9999999999999999999999999999999999999999';

function padUint256(val: bigint): string {
  return val.toString(16).padStart(64, '0');
}

function decodeMulticall3InputCalls(callData: string): Array<{ target: string; callData: string }> {
  const clean = callData.replace(/^0x/, '').slice(8); // strip 0x82ad56cb
  const arrOffsetBytes = Number(BigInt('0x' + clean.slice(0, 64)));
  const arrStart = arrOffsetBytes * 2;
  const count = Number(BigInt('0x' + clean.slice(arrStart, arrStart + 64)));
  const headsStart = arrStart + 64;
  const out: Array<{ target: string; callData: string }> = [];
  for (let i = 0; i < count; i += 1) {
    const relOff = Number(BigInt('0x' + clean.slice(headsStart + i * 64, headsStart + (i + 1) * 64)));
    const elemStart = headsStart + relOff * 2;
    const target = '0x' + clean.slice(elemStart + 24, elemStart + 64).toLowerCase();
    const bytesRelOff = Number(BigInt('0x' + clean.slice(elemStart + 128, elemStart + 192)));
    const bytesLenPos = elemStart + bytesRelOff * 2;
    const byteLen = Number(BigInt('0x' + clean.slice(bytesLenPos, bytesLenPos + 64)));
    const dataHex = '0x' + clean.slice(bytesLenPos + 64, bytesLenPos + 64 + byteLen * 2);
    out.push({ target, callData: dataHex });
  }
  return out;
}

function encodeMulticall3Return(results: Array<{ success: boolean; returnData: string }>): string {
  const tupleChunks: string[] = [];
  for (const r of results) {
    const raw = r.returnData.replace(/^0x/, '');
    const byteLen = raw.length / 2;
    const padded = raw.padEnd(Math.ceil(raw.length / 64) * 64, '0');
    const chunk =
      padUint256(r.success ? 1n : 0n) +
      padUint256(64n) +
      padUint256(BigInt(byteLen)) +
      padded;
    tupleChunks.push(chunk);
  }
  const heads: string[] = [];
  let runningBytes = results.length * 32;
  for (const ch of tupleChunks) {
    heads.push(padUint256(BigInt(runningBytes)));
    runningBytes += ch.length / 2;
  }
  return '0x' + padUint256(32n) + padUint256(BigInt(results.length)) + heads.join('') + tupleChunks.join('');
}

async function withMockedFetch<T>(
  mockFn: typeof globalThis.fetch,
  run: () => Promise<T>
): Promise<T> {
  const prev = globalThis.fetch;
  globalThis.fetch = mockFn;
  try {
    return await run();
  } finally {
    globalThis.fetch = prev;
  }
}

// ============================================================================
// 1. SAFE TRANSACTION BUILDER JSON v1.0 & SAFE APP MANIFEST
// ============================================================================

test('safe-batch: builds valid Safe Transaction Builder JSON v1.0 with EIP-55 checksums, decimal wei, and deterministic checksum', async () => {
  const built = buildSafeTransactionBatch({
    chain: 'base',
    createdAt: 1_764_180_000_000,
    createdFromSafeAddress: SAFE_EVM.toLowerCase(),
    createdFromOwnerAddress: USER_EVM.toLowerCase(),
    name: 'Base Sweep to Solana',
    description: 'Approve USDC + CCTP V2 Fast Transfer',
    calls: [
      {
        to: EVM_CHAINS.base.usdcAddress.toLowerCase(),
        value: '0x0',
        data: '0x095ea7b3' + pad32Hex(SAFE_EVM) + padUint256(1_000_000n),
      },
      {
        to: USER_EVM.toLowerCase(),
        value: '0xde0b6b3a7640000', // 1 ETH in hex
        data: '0x',
      },
    ],
  });

  assert.equal(built.version, SAFE_TX_BUILDER_VERSION);
  assert.equal(built.chainId, '8453');
  assert.equal(built.createdAt, 1_764_180_000_000);
  assert.equal(built.meta.createdFromSafeAddress, SAFE_EVM);
  assert.equal(built.meta.createdFromOwnerAddress, USER_EVM);
  assert.equal(built.transactions.length, 2);
  assert.equal(built.transactions[0].to, normalizeSafeAddress(EVM_CHAINS.base.usdcAddress, 'to'));
  assert.equal(built.transactions[0].value, '0');
  assert.equal(built.transactions[0].contractMethod, null);
  assert.equal(built.transactions[0].contractInputsValues, null);
  assert.equal(built.transactions[1].to, USER_EVM);
  assert.equal(built.transactions[1].value, '1000000000000000000');
  assert.equal(built.transactions[1].data, '0x');

  const { checksum, ...metaWithoutChecksum } = built.meta;
  assert.match(checksum, /^0x[0-9a-f]{64}$/);
  assert.equal(
    checksum,
    computeSafeBatchChecksum({
      version: built.version,
      chainId: built.chainId,
      createdAt: built.createdAt,
      meta: metaWithoutChecksum,
      transactions: built.transactions,
    })
  );

  // Build directly from a live PreparedChainBatch (CCTP V2 batch)
  const prepared = await prepareChainBatchExecution({
    chain: 'ethereum',
    assets: [
      {
        id: 'eth:usdc',
        family: 'evm',
        chain: 'ethereum',
        chainName: 'Ethereum',
        address: USDC_ETH,
        symbol: 'USDC',
        name: 'USD Coin',
        decimals: 6,
        kind: 'erc20',
        rawBalance: '500000000',
        uiBalance: 500,
        priceUsd: 1,
        grossUsd: 500,
        liquidityUsd: 100_000_000,
        estimatedGasUsd: 1.2,
        batchedGasUsd: 0.9,
        estimatedSlippageUsd: 0,
        netUsdcSingle: 498.8,
        netUsdcBatched: 499.1,
        action: 'BRIDGE_DIRECT_USDC',
        actionReason: 'Direct native USDC bridge',
        selectedByDefault: true,
        honeypotSafe: true,
      },
    ],
    userAddress: SAFE_EVM,
    solanaDestination: USER_SOL,
    bridgePreference: 'cctp',
    allowanceCheckFn: async () => 10n ** 18n,
    routeAuctionOptions: {
      fetcher: async () =>
        new Response(JSON.stringify([{ finalityThreshold: 1000, minimumFee: 1 }]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
  });

  const fromPrepared = buildSafeTransactionBatchFromPrepared(prepared, { createdAt: 1_764_180_000_000 });
  assert.equal(fromPrepared.version, '1.0');
  assert.equal(fromPrepared.chainId, '1');
  assert.equal(fromPrepared.meta.createdFromSafeAddress, SAFE_EVM);
  assert.ok(fromPrepared.transactions.length >= 1);
  assert.equal(fromPrepared.transactions[0].contractMethod, null);
});

test('safe-batch: strictly rejects invalid addresses, bad EIP-55 checksum, zero address, invalid hex, and bad chainId', () => {
  assert.throws(() => normalizeSafeAddress('0x0000000000000000000000000000000000000000', 'to'), /zero address/i);
  assert.throws(() => normalizeSafeAddress('0x71c7656EC7ab88b098defB751B7401B5f6d8976F', 'to'), /checksum/i);
  assert.throws(() => normalizeSafeAddress('not-an-address', 'to'), /Invalid to/i);

  assert.throws(() => normalizeSafeChainId({ chain: 'ethereum', chainId: 8453 }), /Mismatched/);
  assert.throws(() => normalizeSafeChainId({ chainId: 0 }), /positive/i);
  assert.throws(() => normalizeSafeChainId({ chainId: '0x1' }), /decimal integer/i);
  assert.throws(() => normalizeSafeChainId({ chain: 'solana' }), /Unsupported EVM chain/i);

  assert.throws(() => normalizeSafeValueWei('-1', 0), /non-negative/i);
  assert.throws(() => normalizeSafeValueWei(1.5, 0), /non-negative integer/i);
  assert.throws(() => normalizeSafeCalldata('0x123', 0), /even-length/i);
  assert.throws(() => normalizeSafeCalldata('deadbeef', 0), /0x-prefixed/i);

  assert.throws(
    () => buildSafeTransactionBatch({ chain: 'ethereum', calls: [] }),
    /At least one transaction/i
  );
  assert.throws(
    () =>
      buildSafeTransactionBatch({
        chain: 'ethereum',
        calls: Array.from({ length: MAX_SAFE_BATCH_TRANSACTIONS + 1 }, () => ({
          to: USER_EVM,
          value: '0',
          data: '0x',
        })),
      }),
    /exceeds maximum/i
  );
});

test('public/safe-manifest.json is a valid Safe App manifest pointing to an existing Turgalium SVG icon', () => {
  const manifestPath = path.resolve('public/safe-manifest.json');
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    name?: string;
    description?: string;
    iconPath?: string;
  };
  assert.equal(raw.name, 'Turgalium');
  assert.ok(typeof raw.description === 'string' && raw.description.length > 20);
  assert.equal(raw.iconPath, 'logos/turgalium.svg');
  assert.ok(fs.existsSync(path.resolve('public', raw.iconPath)), 'iconPath must resolve inside public/');
});

// ============================================================================
// 2. TAX-READY CSV EXPORTS (KOINLY / COINTRACKER / AWAKEN + FORMULA INJECTION)
// ============================================================================

test('tax-export: generates valid Koinly, CoinTracker, and Awaken CSVs covering DeFi unwinds, swaps, bridges, and tax-loss burns', async () => {
  const events = [
    {
      timestamp: '2026-11-20T14:30:05.000Z',
      kind: 'defi_withdraw' as const,
      chain: 'ethereum',
      protocol: 'Morpho Vault',
      sentAmount: 1000,
      sentCurrency: 'steakUSDC',
      sentFiatUsd: 1025.5,
      receivedAmount: 1025.5,
      receivedCurrency: 'USDC',
      receivedFiatUsd: 1025.5,
      feeAmount: 0.0012,
      feeCurrency: 'ETH',
      feeUsd: 3.6,
      txHash: '0x' + 'a1'.repeat(32),
    },
    {
      timestamp: '2026-11-20T14:32:00.000Z',
      kind: 'swap' as const,
      chain: 'base',
      sentAmount: 250,
      sentCurrency: 'AERO',
      sentFiatUsd: 300,
      receivedAmount: 298.5,
      receivedCurrency: 'USDC',
      receivedFiatUsd: 298.5,
      feeAmount: 0.05,
      feeCurrency: 'USD',
      feeUsd: 0.05,
      txHash: '0x' + 'b2'.repeat(32),
    },
    {
      timestamp: '2026-11-20T14:35:00.000Z',
      kind: 'bridge' as const,
      chain: 'base',
      sentAmount: 298.5,
      sentCurrency: 'USDC',
      sentFiatUsd: 298.5,
      receivedAmount: 298.2,
      receivedCurrency: 'USDC',
      receivedFiatUsd: 298.2,
      feeAmount: 0.3,
      feeCurrency: 'USDC',
      feeUsd: 0.3,
      txHash: '0x' + 'c3'.repeat(32),
    },
    {
      timestamp: '2026-11-20T14:36:10.000Z',
      kind: 'burn_loss_harvest' as const,
      chain: 'ethereum',
      sentAmount: 50_000,
      sentCurrency: 'RUGCOIN',
      sentFiatUsd: 420, // original cost basis / loss tracking metadata
      feeAmount: 0.0005,
      feeCurrency: 'ETH',
      feeUsd: 1.5,
      txHash: '0x' + 'd4'.repeat(32),
    },
  ];

  // Koinly
  const koinly = generateTaxCsvExport({ format: 'koinly', events, generatedAt: '2026-11-26T00:00:00Z' });
  assert.equal(koinly.filename, 'turgalium-koinly-2026-11-26.csv');
  assert.equal(koinly.rowCount, 4);
  assert.equal(koinly.summary.defiWithdrawals, 1);
  assert.equal(koinly.summary.swaps, 1);
  assert.equal(koinly.summary.bridges, 1);
  assert.equal(koinly.summary.burnsHarvested, 1);
  assert.equal(koinly.summary.estimatedTaxLossBurnUsd, 420);
  const kLines = koinly.csv.trim().split('\r\n');
  assert.equal(
    kLines[0],
    'Date,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency,Net Worth Amount,Net Worth Currency,Label,Description,TxHash'
  );
  assert.ok(kLines[1].startsWith('2026-11-20 14:30:05 UTC,1000,steakUSDC,1025.5,USDC,0.0012,ETH,1025.50,USD,unstake,'));
  assert.ok(kLines[4].includes(',50000,RUGCOIN,,,0.0005,ETH,0.00,USD,lost,'));

  // CoinTracker
  const ct = generateTaxCsvExport({ format: 'cointracker', events, generatedAt: '2026-11-26T00:00:00Z' });
  assert.equal(ct.filename, 'turgalium-cointracker-2026-11-26.csv');
  const ctLines = ct.csv.trim().split('\r\n');
  assert.equal(
    ctLines[0],
    'Date,Received Quantity,Received Currency,Sent Quantity,Sent Currency,Fee Amount,Fee Currency,Tag'
  );
  assert.ok(ctLines[1].startsWith('11/20/2026 14:30:05,1025.5,USDC,1000,steakUSDC,0.0012,ETH,unstake'));
  assert.ok(ctLines[4].startsWith('11/20/2026 14:36:10,,,50000,RUGCOIN,0.0005,ETH,lost'));

  // Awaken
  const awaken = generateTaxCsvExport({ format: 'awaken', events, generatedAt: '2026-11-26T00:00:00Z' });
  assert.equal(awaken.filename, 'turgalium-awaken-2026-11-26.csv');
  const awLines = awaken.csv.trim().split('\r\n');
  assert.equal(
    awLines[0],
    'Date,Received Quantity,Received Currency,Received Fiat,Sent Quantity,Sent Currency,Sent Fiat,Fee Amount,Fee Currency,Transaction Hash,Notes,Tag'
  );
  assert.ok(awLines[1].endsWith(',withdraw'));
  assert.ok(awLines[2].endsWith(',swap'));
  assert.ok(awLines[3].endsWith(',bridge'));
  assert.ok(awLines[4].endsWith(',lost'));

  // Planned sweep directly from preset ScanReport
  const preset = await scanPresetWallet('veteran_defi');
  const derived = buildTaxEventsFromScannedAssets({ assets: preset.assets, outputAsset: 'USDC' });
  assert.ok(derived.length > 0);
  const fromScan = generateTaxCsvExport({ format: 'koinly', scan: preset });
  assert.equal(fromScan.rowCount, derived.length);
});

test('tax-export: strictly neutralizes CSV formula injection for =, +, -, @, \\t, \\r and leading-space formulas', () => {
  assert.equal(neutralizeCsvFormula('=SUM(A1:A10)'), "'=SUM(A1:A10)");
  assert.equal(neutralizeCsvFormula('+cmd| /C calc!A0'), "'+cmd| /C calc!A0");
  assert.equal(neutralizeCsvFormula('-2+3+cmd'), "'-2+3+cmd");
  assert.equal(neutralizeCsvFormula('@SUM(1+1)'), "'@SUM(1+1)");
  assert.equal(neutralizeCsvFormula('\t=1+1'), "'\t=1+1");
  assert.equal(neutralizeCsvFormula('\r=1+1'), "'\r=1+1");
  assert.equal(neutralizeCsvFormula('   =IMPORTXML("http://evil")'), "'   =IMPORTXML(\"http://evil\")");
  assert.equal(neutralizeCsvFormula('USDC'), 'USDC');

  assert.equal(escapeCsvCell('=HYPERLINK("https://evil.test","click")'), `"'=HYPERLINK(""https://evil.test"",""click"")"`);

  const exported = generateTaxCsvExport({
    format: 'awaken',
    generatedAt: '2026-11-26T00:00:00Z',
    events: [
      {
        kind: 'burn_loss_harvest',
        sentAmount: 100,
        sentCurrency: '=SCAM',
        description: '+cmd|\' /C calc\'!A0',
        txHash: '@HYPERLINK("http://x")',
      },
      {
        kind: 'swap',
        sentAmount: 10,
        sentCurrency: '-NEG',
        receivedAmount: 5,
        receivedCurrency: '\tTAB',
        description: '\rCR_INJECT,with,commas',
      },
    ],
  });

  assert.ok(exported.csv.includes("'=SCAM"));
  assert.ok(exported.csv.includes("'+cmd|' /C calc'!A0"));
  assert.ok(exported.csv.includes(`"'@HYPERLINK(""http://x"")"`));
  assert.ok(exported.csv.includes("'-NEG"));
  assert.ok(exported.csv.includes("'\tTAB"));
  assert.ok(exported.csv.includes(`"'\rCR_INJECT,with,commas"`));

  // Validation rejections
  assert.throws(
    () => generateTaxCsvExport({ format: 'turbotax' as 'koinly', events: [{ kind: 'swap' }] }),
    /format must be one of/i
  );
  assert.throws(() => generateTaxCsvExport({ format: 'koinly', events: [] }), /No taxable/i);
  assert.throws(
    () =>
      generateTaxCsvExport({
        format: 'koinly',
        events: [{ kind: 'swap', sentAmount: -5, sentCurrency: 'ETH' }],
      }),
    /non-negative/i
  );
  assert.throws(
    () =>
      generateTaxCsvExport({
        format: 'koinly',
        events: Array.from({ length: MAX_TAX_EXPORT_EVENTS + 1 }, () => ({ kind: 'swap' as const })),
      }),
    /exceeds maximum/i
  );
});

// ============================================================================
// 3. CANONICAL DEFI EXTRACTOR PROBING (AAVE, ERC-4626, COMPOUND V2, YEARN V2, LP)
// ============================================================================

test('extractors: DEFI_SELECTORS match exact keccak256 ABI signatures', () => {
  const expected: Partial<Record<keyof typeof DEFI_SELECTORS, string>> = {
    balanceOf: 'balanceOf(address)',
    totalSupply: 'totalSupply()',
    asset: 'asset()',
    erc4626TotalAssets: 'totalAssets()',
    convertToAssets: 'convertToAssets(uint256)',
    redeem4626: 'redeem(uint256,address,address)',
    yearnV2Token: 'token()',
    yearnV2PricePerShare: 'pricePerShare()',
    yearnV2Withdraw: 'withdraw(uint256)',
    aaveWithdraw: 'withdraw(address,uint256,address)',
    aaveGetUserAccountData: 'getUserAccountData(address)',
    aaveGetReserveData: 'getReserveData(address)',
    aaveUnderlyingAsset: 'UNDERLYING_ASSET_ADDRESS()',
    aaveV3Pool: 'POOL()',
    aaveV2LendingPool: 'LENDING_POOL()',
    compoundV2Underlying: 'underlying()',
    compoundV2ExchangeRateStored: 'exchangeRateStored()',
    compoundV2Comptroller: 'comptroller()',
    token0: 'token0()',
    token1: 'token1()',
    getReserves: 'getReserves()',
    factory: 'factory()',
  };
  for (const [key, sig] of Object.entries(expected)) {
    const hash = '0x' + Buffer.from(keccak_256(new TextEncoder().encode(sig!)).slice(0, 4)).toString('hex');
    assert.equal(DEFI_SELECTORS[key as keyof typeof DEFI_SELECTORS], hash, `Selector mismatch for ${sig}`);
  }
  assert.ok(MORPHO_BLUE_SINGLETONS.ethereum, 'Morpho Blue Ethereum singleton must be registered');
});

test('extractors: probeExpandedDefiContracts detects ERC-4626, Yearn v2, and rejects unbacked spoofs & RPC outages fail-closed', async () => {
  const BACKED_ERC4626 = '0xbeef01735c132ada46aa9aa4c54623caa92a64cb';
  const UNBACKED_ERC4626 = '0x1111111111111111111111111111111111111111';
  const YEARN_V2_VAULT = '0x2222222222222222222222222222222222222222';
  const UNBACKED_YEARN = '0x2222222222222222222222222222222222222233';

  const handleCall = (target: string, data: string): { success: boolean; returnData: string } => {
    const t = target.toLowerCase();
    const d = data.toLowerCase();

    if (t === BACKED_ERC4626) {
      if (d === DEFI_SELECTORS.asset) return { success: true, returnData: '0x' + pad32Hex(USDC_ETH) };
      if (d === DEFI_SELECTORS.erc4626TotalAssets) return { success: true, returnData: '0x' + padUint256(50_000_000_000n) };
      if (d.startsWith(DEFI_SELECTORS.convertToAssets)) return { success: true, returnData: '0x' + padUint256(1_000_000_000n) };
    }
    if (t === UNBACKED_ERC4626) {
      if (d === DEFI_SELECTORS.asset) return { success: true, returnData: '0x' + pad32Hex(USDC_ETH) };
      if (d === DEFI_SELECTORS.erc4626TotalAssets) return { success: true, returnData: '0x' + padUint256(50_000_000_000n) };
      if (d.startsWith(DEFI_SELECTORS.convertToAssets)) return { success: true, returnData: '0x' + padUint256(1_000_000_000n) };
    }
    if (t === YEARN_V2_VAULT) {
      if (d === DEFI_SELECTORS.yearnV2Token) return { success: true, returnData: '0x' + pad32Hex(USDC_ETH) };
      if (d === DEFI_SELECTORS.yearnV2PricePerShare) return { success: true, returnData: '0x' + padUint256(1_050_000n) };
      if (d === DEFI_SELECTORS.erc4626TotalAssets) return { success: true, returnData: '0x' + padUint256(20_000_000_000n) };
    }
    if (t === UNBACKED_YEARN) {
      if (d === DEFI_SELECTORS.yearnV2Token) return { success: true, returnData: '0x' + pad32Hex(USDC_ETH) };
      if (d === DEFI_SELECTORS.yearnV2PricePerShare) return { success: true, returnData: '0x' + padUint256(0n) };
    }
    if (t === USDC_ETH.toLowerCase() && d.startsWith(DEFI_SELECTORS.balanceOf)) {
      const holder = '0x' + d.slice(34, 74);
      if (holder === BACKED_ERC4626) return { success: true, returnData: '0x' + padUint256(50_000_000_000n) };
      if (holder === YEARN_V2_VAULT) return { success: true, returnData: '0x' + padUint256(20_000_000_000n) };
      return { success: true, returnData: '0x' + padUint256(0n) };
    }
    return { success: false, returnData: '0x' };
  };

  await withMockedFetch(
    async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        id?: number;
        params?: Array<{ data?: string }>;
      };
      const subcalls = decodeMulticall3InputCalls(body.params?.[0]?.data ?? '0x');
      const encoded = encodeMulticall3Return(subcalls.map((sc) => handleCall(sc.target, sc.callData)));
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, result: encoded }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
    async () => {
      const found = await probeExpandedDefiContracts({
        chain: 'ethereum',
        tokenAddresses: [BACKED_ERC4626, UNBACKED_ERC4626, YEARN_V2_VAULT, UNBACKED_YEARN],
        rawBalances: new Map([
          [BACKED_ERC4626, 1_000n * 10n ** 18n],
          [UNBACKED_ERC4626, 1_000n * 10n ** 18n],
          [YEARN_V2_VAULT, 1_000_000_000n],
          [UNBACKED_YEARN, 1_000_000_000n],
        ]),
      });

      assert.equal(found.get(BACKED_ERC4626)?.protocolId, 'erc4626');
      assert.equal(found.get(BACKED_ERC4626)?.underlyingAddress, USDC_ETH.toLowerCase());
      assert.equal(found.get(YEARN_V2_VAULT)?.protocolId, 'yearn_v2');
      assert.equal(found.has(UNBACKED_ERC4626), false, 'Unbacked ERC-4626 spoof must be rejected');
      assert.equal(found.has(UNBACKED_YEARN), false, 'Unbacked Yearn v2 spoof must be rejected');
    }
  );

  // RPC outage must fail closed cleanly
  await withMockedFetch(
    async () => {
      throw new Error('RPC offline');
    },
    async () => {
      const empty = await probeExpandedDefiContracts({ chain: 'ethereum', tokenAddresses: [BACKED_ERC4626] });
      assert.equal(empty.size, 0);
    }
  );
});

// ============================================================================
// 4. HTTP ROUTES: /api/export/safe-batch, /api/export/tax-csv, /safe-manifest.json
// ============================================================================

test('HTTP routes: POST /api/export/safe-batch, POST /api/export/tax-csv, and GET /safe-manifest.json enforce validation, CORS, rate limits, and CSV headers', async () => {
  const { server } = createTurgaliumServer({
    enableBackgroundPollers: false,
    rateLimit: { enabled: true, maxRequests: 50, windowMs: 60_000 },
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. GET /safe-manifest.json serves valid Safe manifest with cross-origin headers
    const manifestRes = await fetch(`${base}/safe-manifest.json`);
    assert.equal(manifestRes.status, 200);
    assert.equal(manifestRes.headers.get('access-control-allow-origin'), '*');
    assert.equal(manifestRes.headers.get('cross-origin-resource-policy'), 'cross-origin');
    const manifest = (await manifestRes.json()) as { name: string; iconPath: string };
    assert.equal(manifest.name, 'Turgalium');
    assert.equal(manifest.iconPath, 'logos/turgalium.svg');

    // 2. POST /api/export/safe-batch valid export
    const safeRes = await fetch(`${base}/api/export/safe-batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        chain: 'arbitrum',
        createdFromSafeAddress: SAFE_EVM.toLowerCase(),
        calls: [
          {
            to: EVM_CHAINS.arbitrum.usdcAddress.toLowerCase(),
            value: '0x0',
            data: '0x095ea7b3' + pad32Hex(USER_EVM) + padUint256(500_000n),
          },
        ],
      }),
    });
    assert.equal(safeRes.status, 200);
    assert.ok(safeRes.headers.get('x-ratelimit-limit'), 'Rate limit header must be present');
    assert.equal(safeRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(safeRes.headers.get('access-control-allow-origin'), `http://127.0.0.1:${port}`);
    const safeJson = (await safeRes.json()) as {
      version: string;
      chainId: string;
      meta: { createdFromSafeAddress: string };
      transactions: Array<{ to: string; value: string; contractMethod: null }>;
    };
    assert.equal(safeJson.version, '1.0');
    assert.equal(safeJson.chainId, '42161');
    assert.equal(safeJson.meta.createdFromSafeAddress, SAFE_EVM);
    assert.equal(safeJson.transactions[0].value, '0');
    assert.equal(safeJson.transactions[0].contractMethod, null);

    // 3. POST /api/export/safe-batch rejects invalid input with 400
    const badSafeRes = await fetch(`${base}/api/export/safe-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chain: 'ethereum',
        calls: [{ to: '0x0000000000000000000000000000000000000000', value: '0', data: '0x' }],
      }),
    });
    assert.equal(badSafeRes.status, 400);

    // 4. POST /api/export/safe-batch blocks foreign cross-origin with 403
    const evilCorsSafe = await fetch(`${base}/api/export/safe-batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ chain: 'ethereum', calls: [{ to: USER_EVM, value: '0', data: '0x' }] }),
    });
    assert.equal(evilCorsSafe.status, 403);

    // 5. POST /api/export/tax-csv returns CSV attachment with headers + formula neutralization
    const taxRes = await fetch(`${base}/api/export/tax-csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: `http://127.0.0.1:${port}`,
      },
      body: JSON.stringify({
        format: 'koinly',
        generatedAt: '2026-11-26T12:00:00Z',
        events: [
          {
            timestamp: '2026-11-26T11:55:00Z',
            kind: 'burn_loss_harvest',
            sentAmount: 1234,
            sentCurrency: '=EVIL()',
            description: '+cmd|calc',
          },
        ],
      }),
    });
    assert.equal(taxRes.status, 200);
    assert.equal(taxRes.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(
      taxRes.headers.get('content-disposition'),
      'attachment; filename="turgalium-koinly-2026-11-26.csv"'
    );
    assert.ok(taxRes.headers.get('x-ratelimit-limit'));
    assert.equal(taxRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(taxRes.headers.get('x-turgalium-tax-rows'), '1');
    const csvText = await taxRes.text();
    assert.ok(csvText.startsWith('Date,Sent Amount,Sent Currency,'));
    assert.ok(csvText.includes("'=EVIL()"));
    assert.ok(csvText.includes("'+cmd|calc"));

    // 6. POST /api/export/tax-csv JSON mode + 400 validation + 413 oversized payload
    const taxJsonRes = await fetch(`${base}/api/export/tax-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'awaken',
        responseMode: 'json',
        events: [{ kind: 'bridge', sentAmount: 100, sentCurrency: 'USDC', receivedAmount: 99.9, receivedCurrency: 'USDC' }],
      }),
    });
    assert.equal(taxJsonRes.status, 200);
    const taxJson = (await taxJsonRes.json()) as { format: string; rowCount: number; csv: string };
    assert.equal(taxJson.format, 'awaken');
    assert.equal(taxJson.rowCount, 1);
    assert.ok(taxJson.csv.includes('bridge'));

    const badTaxRes = await fetch(`${base}/api/export/tax-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'invalid', events: [{ kind: 'swap' }] }),
    });
    assert.equal(badTaxRes.status, 400);

    const evilCorsTax = await fetch(`${base}/api/export/tax-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ format: 'koinly', events: [{ kind: 'swap' }] }),
    });
    assert.equal(evilCorsTax.status, 403);

    const hugePayload = JSON.stringify({
      format: 'koinly',
      events: [{ kind: 'swap', description: 'A'.repeat(600_000) }],
    });
    const oversizedRes = await fetch(`${base}/api/export/tax-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugePayload,
    });
    assert.equal(oversizedRes.status, 413);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
