import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import {
  decodeMarginfiAccountData,
  decodeMarginfiBankData,
  evaluateMarginfiAccount,
  MARGINFI_ACCOUNT_DISCRIMINATOR,
  MARGINFI_BANK_DISCRIMINATOR,
  MARGINFI_PROGRAM_ID,
  readMarginfiI80F48,
  writeMarginfiI80F48,
} from '../src/solana/marginfi.js';
import {
  clearSolanaPositionMonitorCaches,
  fetchSolanaPositionMonitor,
} from '../src/solana/position-monitor.js';
import {
  buildPersonalizedSolanaInsights,
  clearSolanaOpportunitiesCaches,
  fetchSolanaOpportunities,
  SOLANA_OPPORTUNITIES_VERSION,
} from '../src/solana/opportunities.js';
import {
  SOLANA_JUPSOL_MINT,
  SOLANA_USDC_MINT,
  SOLANA_WSOL_MINT,
} from '../src/solana/yield-park.js';
import { TOKEN_REGISTRY } from '../src/scanner/chains.js';
import { createTurgaliumServer } from '../src/server/app.js';

const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4';
const JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';
const CORVUSSOL_MINT = 'CorvuSSoLxPKLoXWXSfn8pFSMhCRHhe7Uwqe874cmwvg';
const STORE_MINT = 'storenSbvkfzircixnaosc5CbzNZVrHJ6S3EKrS1yqR';

function detPubkey(seed: string): string {
  const bytes = createHash('sha256').update(`turgalium-opp-test:${seed}`).digest();
  return new PublicKey(bytes).toBase58();
}

function buildMockMarginfiBankBuffer(opts: {
  mint: string;
  decimals: number;
  group: string;
  assetShareValue: number;
  liabilityShareValue: number;
  assetWeightInit: number;
  assetWeightMaint: number;
  liabilityWeightInit: number;
  liabilityWeightMaint: number;
  emodeTag?: number;
  emodeEntries?: Array<{ cTag: number; flags?: number; wInit: number; wMaint: number }>;
  lendingAprPct?: number;
  borrowingAprPct?: number;
  oraclePriceUsd?: number;
}): Buffer {
  const buf = Buffer.alloc(3912);
  MARGINFI_BANK_DISCRIMINATOR.copy(buf, 0);
  new PublicKey(opts.mint).toBuffer().copy(buf, 8);
  buf[40] = opts.decimals;
  new PublicKey(opts.group).toBuffer().copy(buf, 41);
  writeMarginfiI80F48(buf, 80, opts.assetShareValue);
  writeMarginfiI80F48(buf, 96, opts.liabilityShareValue);
  writeMarginfiI80F48(buf, 256, 1_000_000);
  writeMarginfiI80F48(buf, 272, 1_200_000);
  writeMarginfiI80F48(buf, 296, opts.assetWeightInit);
  writeMarginfiI80F48(buf, 312, opts.assetWeightMaint);
  writeMarginfiI80F48(buf, 328, opts.liabilityWeightInit);
  writeMarginfiI80F48(buf, 344, opts.liabilityWeightMaint);
  if (opts.emodeTag) {
    buf.writeUInt16LE(opts.emodeTag, 920);
  }
  const entries = opts.emodeEntries ?? [];
  for (let i = 0; i < entries.length && i < 10; i += 1) {
    const off = 944 + i * 40;
    buf.writeUInt16LE(entries[i].cTag, off);
    buf[off + 2] = entries[i].flags ?? 1;
    writeMarginfiI80F48(buf, off + 8, entries[i].wInit);
    writeMarginfiI80F48(buf, off + 24, entries[i].wMaint);
  }
  const u32Max = 4_294_967_295;
  if (opts.lendingAprPct !== undefined) {
    buf.writeUInt32LE(Math.round((opts.lendingAprPct / 1000) * u32Max), 1380);
  }
  if (opts.borrowingAprPct !== undefined) {
    buf.writeUInt32LE(Math.round((opts.borrowingAprPct / 1000) * u32Max), 1384);
  }
  if (opts.oraclePriceUsd !== undefined) {
    writeMarginfiI80F48(buf, 1408, opts.oraclePriceUsd);
  }
  return buf;
}

function buildMockMarginfiAccountBuffer(opts: {
  group: string;
  authority: string;
  balances: Array<{ bank: string; assetShares: number; liabShares: number }>;
}): Buffer {
  const buf = Buffer.alloc(2312);
  MARGINFI_ACCOUNT_DISCRIMINATOR.copy(buf, 0);
  new PublicKey(opts.group).toBuffer().copy(buf, 8);
  new PublicKey(opts.authority).toBuffer().copy(buf, 40);
  for (let i = 0; i < opts.balances.length && i < 16; i += 1) {
    const off = 72 + i * 104;
    buf[off] = 1;
    new PublicKey(opts.balances[i].bank).toBuffer().copy(buf, off + 1);
    writeMarginfiI80F48(buf, off + 40, opts.balances[i].assetShares);
    writeMarginfiI80F48(buf, off + 56, opts.balances[i].liabShares);
  }
  return buf;
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('Marginfi binary decoder computes exact I80F48 shares, BankCache APRs, and E-Mode Health Factor', () => {
  const group = detPubkey('mfi-group');
  const authority = detPubkey('mfi-wallet');
  const jlpBankPk = detPubkey('bank-jlp');
  const usdcBankPk = detPubkey('bank-usdc');
  const accPk = detPubkey('acc-jlp-usdc');

  // Verify round-trip I80F48 precision
  const tmp = Buffer.alloc(16);
  writeMarginfiI80F48(tmp, 0, 123456.789012);
  assert.ok(Math.abs(readMarginfiI80F48(tmp, 0) - 123456.789012) < 1e-6);

  // JLP bank (tag 619, base awMaint 0.65) vs USDC bank (emode entry cTag=619 -> wMaint 0.99, lwMaint 1.05, borrow 6.76%)
  const jlpBankBuf = buildMockMarginfiBankBuffer({
    mint: JLP_MINT,
    decimals: 6,
    group,
    assetShareValue: 1.0,
    liabilityShareValue: 1.05,
    assetWeightInit: 0.5,
    assetWeightMaint: 0.65,
    liabilityWeightInit: 1.1,
    liabilityWeightMaint: 1.05,
    emodeTag: 619,
    lendingAprPct: 0.02,
    borrowingAprPct: 1.57,
    oraclePriceUsd: 3.35,
  });
  const usdcBankBuf = buildMockMarginfiBankBuffer({
    mint: SOLANA_USDC_MINT,
    decimals: 6,
    group,
    assetShareValue: 1.25,
    liabilityShareValue: 1.4,
    assetWeightInit: 1.0,
    assetWeightMaint: 1.0,
    liabilityWeightInit: 1.1,
    liabilityWeightMaint: 1.05,
    emodeEntries: [{ cTag: 619, wInit: 0.94, wMaint: 0.99 }],
    lendingAprPct: 6.32,
    borrowingAprPct: 6.76,
    oraclePriceUsd: 1.0,
  });

  // 3,750 JLP deposited ($12,562.50), 10,640 USDC borrowed (7,600 shares * 1.4 = 10,640 USDC)
  const accBuf = buildMockMarginfiAccountBuffer({
    group,
    authority,
    balances: [
      { bank: jlpBankPk, assetShares: 3_750_000_000, liabShares: 0 },
      { bank: usdcBankPk, assetShares: 0, liabShares: 7_600_000_000 },
    ],
  });

  const decAcc = decodeMarginfiAccountData(accPk, accBuf);
  const decJlp = decodeMarginfiBankData(jlpBankPk, jlpBankBuf);
  const decUsdc = decodeMarginfiBankData(usdcBankPk, usdcBankBuf);
  assert.ok(decAcc && decJlp && decUsdc);
  assert.equal(decUsdc.borrowingAprPct, 6.76);
  assert.equal(decUsdc.lendingAprPct, 6.32);

  const banks = new Map([
    [jlpBankPk, decJlp],
    [usdcBankPk, decUsdc],
  ]);
  const prices = new Map([
    [JLP_MINT, 3.35],
    [SOLANA_USDC_MINT, 1.0],
  ]);

  const evaluated = evaluateMarginfiAccount(decAcc, banks, prices);
  assert.ok(evaluated);
  assert.equal(evaluated.emodeActive, true);
  assert.equal(evaluated.totalDepositUsd, 12562.5);
  assert.equal(evaluated.totalBorrowUsd, 10640);
  assert.equal(evaluated.netEquityUsd, 1922.5);
  assert.equal(evaluated.weightedBorrowAprPct, 6.76);
  // With E-Mode (0.99 / 1.05): (12562.5 * 0.99) / (10640 * 1.05) = 12436.875 / 11172 = 1.11
  assert.equal(evaluated.healthFactor, 1.11);
  assert.equal(evaluated.healthStatus, 'at_risk');
  assert.equal(evaluated.incompleteBanks, false);
  assert.equal(evaluated.deposits[0].amountRaw, '3750000000');

  // Verify partial bank decode fails closed: disables E-Mode boost & flags incompleteBanks
  const partialBanks = new Map([[jlpBankPk, decJlp]]);
  const partialEval = evaluateMarginfiAccount(decAcc, partialBanks, prices);
  assert.ok(partialEval);
  assert.equal(partialEval.incompleteBanks, true);
  assert.equal(partialEval.emodeActive, false);
  assert.equal(partialEval.healthFactor, null);

  // Verify forged Anchor discriminator is rejected
  const badBuf = Buffer.from(accBuf);
  badBuf[0] ^= 0xff;
  assert.equal(decodeMarginfiAccountData(accPk, badBuf), null);
});

test('fetchSolanaPositionMonitor integrates Marginfi E-Mode accounts, JLP live APY, stORE/corvusSOL metadata, and exact net equity math', async () => {
  clearSolanaPositionMonitorCaches();

  const wallet = detPubkey('full-mfi-wallet');
  const group = detPubkey('mfi-group-2');
  const jlpBankPk = detPubkey('mfi-bank-jlp-2');
  const usdcBankPk = detPubkey('mfi-bank-usdc-2');
  const mfiAccPk = detPubkey('mfi-acc-2');

  const jlpBankB64 = buildMockMarginfiBankBuffer({
    mint: JLP_MINT,
    decimals: 6,
    group,
    assetShareValue: 1.0,
    liabilityShareValue: 1.0,
    assetWeightInit: 0.5,
    assetWeightMaint: 0.65,
    liabilityWeightInit: 1.1,
    liabilityWeightMaint: 1.05,
    emodeTag: 619,
    lendingAprPct: 0.02,
    borrowingAprPct: 1.5,
    oraclePriceUsd: 3.35,
  }).toString('base64');

  const usdcBankB64 = buildMockMarginfiBankBuffer({
    mint: SOLANA_USDC_MINT,
    decimals: 6,
    group,
    assetShareValue: 1.0,
    liabilityShareValue: 1.0,
    assetWeightInit: 1.0,
    assetWeightMaint: 1.0,
    liabilityWeightInit: 1.1,
    liabilityWeightMaint: 1.05,
    emodeEntries: [{ cTag: 619, wInit: 0.94, wMaint: 0.99 }],
    lendingAprPct: 6.32,
    borrowingAprPct: 6.76,
    oraclePriceUsd: 1.0,
  }).toString('base64');

  const mfiAccB64 = buildMockMarginfiAccountBuffer({
    group,
    authority: wallet,
    balances: [
      { bank: jlpBankPk, assetShares: 3_000_000_000, liabShares: 0 }, // 3,000 JLP = $10,050
      { bank: usdcBankPk, assetShares: 0, liabShares: 8_000_000_000 }, // 8,000 USDC debt
    ],
  }).toString('base64');

  const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('mock-rpc')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; params?: unknown[] };
      if (body.method === 'getBalance') {
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 500_123 }, value: 1_000_000_000 } }); // 1 SOL = $65
      }
      if (body.method === 'getTokenAccountsByOwner') {
        const filter = (body.params?.[1] ?? {}) as { programId?: string };
        if (filter.programId === SPL_TOKEN_PROGRAM) {
          return jsonResp({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 500_123 },
              value: [
                {
                  pubkey: detPubkey('ata-store'),
                  account: {
                    lamports: 2039280,
                    data: {
                      parsed: {
                        info: {
                          mint: STORE_MINT,
                          owner: wallet,
                          state: 'initialized',
                          tokenAmount: { amount: '1000000000000', decimals: 11, uiAmount: 10 }, // 10 stORE = $700
                        },
                      },
                    },
                  },
                },
                {
                  pubkey: detPubkey('ata-corvus'),
                  account: {
                    lamports: 2039280,
                    data: {
                      parsed: {
                        info: {
                          mint: CORVUSSOL_MINT,
                          owner: wallet,
                          state: 'initialized',
                          tokenAmount: { amount: '100000000', decimals: 9, uiAmount: 0.1 }, // 0.1 corvusSOL = $6.70 (NOT dust!)
                        },
                      },
                    },
                  },
                },
                {
                  pubkey: detPubkey('ata-jupsol-micro'),
                  account: {
                    lamports: 2039280,
                    data: {
                      parsed: {
                        info: {
                          mint: SOLANA_JUPSOL_MINT,
                          owner: wallet,
                          state: 'initialized',
                          tokenAmount: { amount: '11', decimals: 9, uiAmount: 1.1e-8 }, // $0.00 -> must NOT inflate yieldingPositionsCount
                        },
                      },
                    },
                  },
                },
              ],
            },
          });
        }
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 500_123 }, value: [] } });
      }
      if (body.method === 'getProgramAccounts' && body.params?.[0] === MARGINFI_PROGRAM_ID) {
        return jsonResp({
          jsonrpc: '2.0',
          id: 1,
          result: [{ pubkey: mfiAccPk, account: { data: [mfiAccB64, 'base64'] } }],
        });
      }
      if (body.method === 'getMultipleAccounts') {
        const keys = (body.params?.[0] as string[]) ?? [];
        return jsonResp({
          jsonrpc: '2.0',
          id: 1,
          result: {
            value: keys.map((k) => {
              if (k === jlpBankPk) return { data: [jlpBankB64, 'base64'] };
              if (k === usdcBankPk) return { data: [usdcBankB64, 'base64'] };
              return null;
            }),
          },
        });
      }
      return jsonResp({ jsonrpc: '2.0', id: 1, result: [] });
    }
    if (url.includes('price/v3')) {
      return jsonResp({
        [SOLANA_WSOL_MINT]: { usdPrice: 65 },
        [SOLANA_USDC_MINT]: { usdPrice: 1.0 },
        [JLP_MINT]: { usdPrice: 3.35 },
        [STORE_MINT]: { usdPrice: 70 },
        [CORVUSSOL_MINT]: { usdPrice: 67 },
        [SOLANA_JUPSOL_MINT]: { usdPrice: 77 },
      });
    }
    if (url.includes('perps-api.jup.ag/v1/jlp-info')) {
      return jsonResp({ jlpApyPct: '22.81', jlpPriceUsdFormatted: '3.35' });
    }
    if (url.includes('lend/v1/earn/tokens')) return jsonResp([]);
    if (url.includes('/obligations')) return jsonResp([]);
    if (url.includes('extra-api.sanctum.so/v1/sol-value')) return jsonResp({ solValues: { [SOLANA_JUPSOL_MINT]: '1180000000' } });
    if (url.includes('extra-api.sanctum.so/v1/apy')) return jsonResp({ apys: { [SOLANA_JUPSOL_MINT]: 0.065 } });
    return jsonResp({}, 404);
  }) as typeof fetch;

  const res = await fetchSolanaPositionMonitor({
    address: wallet,
    rpcUrls: ['https://mock-rpc.example'],
    fetchFn: mockFetch,
  });

  assert.deepEqual(res.degradedSources, []);
  const mfiJlp = res.positions.find((p) => p.id.startsWith('marginfi:'));
  assert.ok(mfiJlp, 'Expected Marginfi JLP collateral row');
  assert.equal(mfiJlp.symbol, 'JLP');
  assert.equal(mfiJlp.protocol, 'Marginfi (Project 0)');
  assert.equal(mfiJlp.usdValue, 10050);
  assert.equal(mfiJlp.debtUsd, 8000);
  assert.equal(mfiJlp.borrowAprPct, 6.76);
  assert.equal(mfiJlp.borrowApyPct, 6.99); // continuous APY: (exp(0.0676) - 1) * 100 = 6.99%
  assert.equal(mfiJlp.emodeActive, true);
  assert.equal(mfiJlp.apyPct, 22.83); // compounded 22.81% Jupiter Perps + 0.02% Marginfi supply
  assert.equal(mfiJlp.netUsdValue, 2050);

  const stOre = res.positions.find((p) => p.mint === STORE_MINT);
  assert.ok(stOre);
  assert.equal(stOre.symbol, 'stORE');
  assert.equal(stOre.protocol, 'ORE');
  assert.equal(stOre.isDust, false);

  const corvus = res.positions.find((p) => p.mint === CORVUSSOL_MINT);
  assert.ok(corvus);
  assert.equal(corvus.symbol, 'corvusSOL');
  assert.equal(corvus.isDust, false, 'Protected LST corvusSOL must not be flagged as dust');

  // Exact reconciled summary: liquid $65 + staked ($700 stORE + $6.70 corvusSOL = $706.70) + net DeFi ($10,050 - $8,000 = $2,050) = $2,821.70
  assert.equal(res.summary.liquidUsd, 65);
  assert.equal(res.summary.stakedYieldUsd, 706.7);
  assert.equal(res.summary.grossDefiUsd, 10050);
  assert.equal(res.summary.totalDebtUsd, 8000);
  assert.equal(res.summary.defiUsd, 2050);
  assert.equal(res.summary.totalUsd, 2821.7);
  // Micro-dust $0.00 JupSOL MUST NOT inflate yieldingPositionsCount (only stORE, corvusSOL, Marginfi JLP = 3)
  assert.equal(res.summary.yieldingPositionsCount, 3);
  assert.equal(res.summary.annualBorrowCostUsd, 559.2); // 8000 * 6.99% compounded borrow APY
});

test('fetchSolanaOpportunities ranks SOL/Stable/Other yields, borrow markets, and personalized refinance & risk alerts cleanly', async () => {
  clearSolanaOpportunitiesCaches();

  const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('yields.llama.fi/pools')) {
      return jsonResp({
        data: [
          {
            pool: 'p-hylo',
            chain: 'Solana',
            project: 'hylo-lsts',
            symbol: 'HYLOSOL',
            tvlUsd: 12_300_000,
            apy: 5.74,
            apyBase: 5.74,
            apyReward: 0,
            ilRisk: 'no',
            stablecoin: false,
            outlier: false,
            poolMeta: '0% rewards fee',
          },
          {
            pool: 'p-kamino-rwa',
            chain: 'Solana',
            project: 'kamino-lend',
            symbol: 'USDC',
            tvlUsd: 29_600_000,
            apy: 11.1,
            apyBase: null, // Verify null apyBase falls back to apy (11.1), NOT 0!
            apyReward: 0,
            ilRisk: 'no',
            stablecoin: true,
            outlier: false,
            poolMeta: 'RockawayX <script>RWA</script> USDC',
          },
          {
            pool: 'p-outlier',
            chain: 'Solana',
            project: 'sketchy',
            symbol: 'SCAM-SOL',
            tvlUsd: 2_000_000,
            apy: 999,
            ilRisk: 'yes',
            stablecoin: false,
            outlier: true,
          },
        ],
      });
    }
    if (url.includes('lend/v1/earn/tokens')) {
      return jsonResp([
        {
          address: '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D',
          symbol: 'jlUSDC',
          decimals: 6,
          totalAssets: '50000000000000',
          totalRate: '375',
          supplyRate: '350',
          rewardsRate: '25',
          asset: { symbol: 'USDC', price: '1.0' },
        },
      ]);
    }
    if (url.includes('7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF/reserves/metrics')) {
      return jsonResp([
        { liquidityToken: 'USDC', liquidityTokenMint: SOLANA_USDC_MINT, supplyApy: '0.038', borrowApy: '0.0555', totalSupplyUsd: '170000000' },
        { liquidityToken: 'SOL', liquidityTokenMint: SOLANA_WSOL_MINT, supplyApy: '0.0284', borrowApy: '0.0421', totalSupplyUsd: '171000000' },
        { liquidityToken: 'USDT', liquidityTokenMint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', supplyApy: '9999', borrowApy: '0.05', totalSupplyUsd: '5000000' }, // Outlier > 250% MUST be rejected
      ]);
    }
    if (url.includes('DxXdAyU3kCjnyggvHmY5nAwg5cRbbmdyX3npfDMjjMek/reserves/metrics')) {
      return jsonResp([
        { liquidityToken: 'USDC', liquidityTokenMint: SOLANA_USDC_MINT, supplyApy: '0.0379', borrowApy: '0.046', totalSupplyUsd: '17680000' },
      ]);
    }
    if (url.includes('perps-api.jup.ag/v1/jlp-info')) {
      return jsonResp({ jlpApyPct: '22.81', aumUsdFormatted: '613840764.48' });
    }
    if (url.includes('extra-api.sanctum.so/v1/apy')) {
      return jsonResp({ apys: { [SOLANA_JUPSOL_MINT]: 0.0651, [JITOSOL_MINT]: 0.0612 } });
    }
    return jsonResp({}, 404);
  }) as typeof fetch;

  const mockPositions = [
    {
      id: 'marginfi:acc1:jlp',
      mint: JLP_MINT,
      tokenAccount: null,
      programKind: 'protocol' as const,
      symbol: 'JLP',
      name: 'Marginfi JLP Collateral',
      protocol: 'Marginfi (Project 0)',
      protocolId: 'marginfi',
      logoKey: 'jupiter',
      category: 'lending' as const,
      categoryLabel: 'Lending' as const,
      balanceUi: 3750,
      balanceRaw: '3750000000',
      decimals: 6,
      priceUsd: 3.35,
      priceSource: 'jupiter' as const,
      usdValue: 12562.5,
      solExchangeRate: null,
      solValue: 200,
      apyPct: 22.83,
      apySource: 'jupiter_perps' as const,
      projectedDailyYieldUsd: 7.85,
      projectedMonthlyYieldUsd: 239,
      projectedAnnualYieldUsd: 2868,
      isDust: false,
      isProtected: true,
      frozen: false,
      riskTier: 'elevated' as const,
      healthStatus: 'at_risk' as const,
      healthFactor: 1.11,
      ltvPct: 84.7,
      debtUsd: 10640,
      borrowAprPct: 6.76,
      borrowApyPct: 6.99,
      borrowSummary: '10,640 USDC @ 6.76% APR (6.99% APY) borrowed',
      netUsdValue: 1922.5,
      emodeActive: true,
      appUrl: 'https://app.0.xyz/',
      suggestedAction: null,
    },
    {
      id: 'native:sol',
      mint: SOLANA_WSOL_MINT,
      tokenAccount: null,
      programKind: 'native' as const,
      symbol: 'SOL',
      name: 'Solana',
      protocol: 'Solana Native',
      protocolId: 'solana',
      logoKey: 'solana',
      category: 'token' as const,
      categoryLabel: 'Liquid' as const,
      balanceUi: 10,
      balanceRaw: '10000000000',
      decimals: 9,
      priceUsd: 65,
      priceSource: 'jupiter' as const,
      usdValue: 650,
      solExchangeRate: 1,
      solValue: 10,
      apyPct: null,
      apySource: 'unavailable' as const,
      projectedDailyYieldUsd: null,
      projectedMonthlyYieldUsd: null,
      projectedAnnualYieldUsd: null,
      isDust: false,
      isProtected: true,
      frozen: false,
      riskTier: 'low' as const,
      healthStatus: 'none' as const,
      healthFactor: null,
      ltvPct: null,
      debtUsd: null,
      appUrl: null,
      suggestedAction: null,
    },
  ];

  const res = await fetchSolanaOpportunities({
    positions: mockPositions,
    fetchFn: mockFetch,
    skipCache: true,
  });

  assert.equal(res.opportunitiesVersion, SOLANA_OPPORTUNITIES_VERSION);
  assert.equal(res.protocolFeeBps, 0);
  assert.deepEqual(res.degradedSources, []);
  // Kamino borrowApy 4.60% -> continuous APR ln(1.046)*100 = 4.50%; borrowApy 4.21% -> APR 4.12%
  assert.equal(res.summary.cheapestUsdcBorrowAprPct, 4.5);
  assert.equal(res.summary.cheapestUsdcBorrowApyPct, 4.6);
  assert.equal(res.summary.cheapestSolBorrowAprPct, 4.12);
  assert.equal(res.summary.cheapestSolBorrowApyPct, 4.21);

  // Outliers (>250% or outlier:true) MUST be filtered out (both DeFiLlama & Kamino supply AND borrowMarkets)
  assert.ok(!res.otherAssetYields.some((p) => p.symbol === 'SCAM-SOL'));
  assert.ok(!res.stablecoinYields.some((p) => p.apyPct > 250));
  assert.ok(!res.borrowMarkets.some((b) => (b.supplyApyPct ?? 0) > 250));
  const usdtBorrow = res.borrowMarkets.find((b) => b.assetSymbol === 'USDT');
  assert.ok(usdtBorrow);
  assert.equal(usdtBorrow.supplyApyPct, null);
  // XSS tags stripped from poolMeta AND apyBase: null fell back cleanly to 11.1 (not 0)
  const rwa = res.stablecoinYields.find((p) => p.symbol === 'USDC' && p.protocol === 'Kamino Lend' && p.apyPct === 11.1);
  assert.ok(rwa);
  assert.equal(rwa.poolMeta?.includes('<script>'), false);
  assert.equal(rwa.apyBasePct, 11.1);
  // Sanctum fallback LSTs MUST NEVER fabricate $50M TVL (tvlUsd === null)
  const sanctumJupSol = res.solYields.find((p) => p.source === 'sanctum');
  assert.ok(sanctumJupSol);
  assert.equal(sanctumJupSol.tvlUsd, null);
  // JLP Perps included
  assert.ok(res.otherAssetYields.some((p) => p.symbol === 'JLP' && p.apyPct === 22.81));

  // Verify strict minTvlUsd excludes unknown-TVL Sanctum fallbacks and smaller pools
  const highTvlRes = await fetchSolanaOpportunities({
    fetchFn: mockFetch,
    minTvlUsd: 100_000_000,
    skipCache: true,
  });
  assert.ok(!highTvlRes.solYields.some((p) => p.source === 'sanctum'));
  assert.ok(highTvlRes.stablecoinYields.every((p) => (p.tvlUsd ?? 0) >= 100_000_000));

  // Personalized insights: tight-HF risk alert + JLP/USDC borrow refinance (6.99% APY -> 4.60% APY) + idle SOL upgrade
  assert.ok(res.personalizedInsights.some((i) => i.kind === 'risk_alert' && i.assetSymbol === 'JLP'));
  const refi = res.personalizedInsights.find((i) => i.kind === 'borrow_refinance');
  assert.ok(refi);
  assert.equal(refi.targetProtocol, 'Kamino Lend (JLP Market)');
  assert.equal(refi.rateDeltaPct, 2.39); // 6.99% - 4.60% compounded borrow APY spread
  assert.equal(refi.estimatedAnnualBenefitUsd, 254.3); // 10640 * 2.39%

  const solUp = res.personalizedInsights.find((i) => i.kind === 'yield_upgrade' && i.assetSymbol === 'SOL');
  assert.ok(solUp);
  assert.ok((solUp.estimatedAnnualBenefitUsd ?? 0) > 35);
  assert.ok(res.summary.totalAnnualUpgradeUsd > 260);

  // Verify buildPersonalizedSolanaInsights directly handles empty positions cleanly
  assert.deepEqual(buildPersonalizedSolanaInsights([], res), []);
});

test('HTTP routes GET/POST /api/solana/opportunities enforce strict 400 validation', async () => {
  const { server } = createTurgaliumServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const badAddr = await fetch(`${baseUrl}/api/solana/opportunities?address=not-a-solana-address`);
    assert.equal(badAddr.status, 400);

    const badTvl = await fetch(`${baseUrl}/api/solana/opportunities?minTvlUsd=5`);
    assert.equal(badTvl.status, 400);

    const badPost = await fetch(`${baseUrl}/api/solana/opportunities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: 'bad', refresh: 'yes' }),
    });
    assert.equal(badPost.status, 400);

    // Crafted non-string JSON address values MUST return 400 (never 500 or bypass)
    const objAddr = await fetch(`${baseUrl}/api/solana/opportunities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: { toString: 1 } }),
    });
    assert.equal(objAddr.status, 400);

    const arrAddr = await fetch(`${baseUrl}/api/solana/opportunities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: [] }),
    });
    assert.equal(arrAddr.status, 400);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('HyperEVM HyperLend TOKEN_REGISTRY includes wstHYPE and kHYPE multi-collateral aTokens', () => {
  const wst = TOKEN_REGISTRY.find(
    (t) => t.chain === 'hyperevm' && t.address.toLowerCase() === '0x0ab8aae3335ed4b373a33d9023b6a6585b149d33'
  );
  const khype = TOKEN_REGISTRY.find(
    (t) => t.chain === 'hyperevm' && t.address.toLowerCase() === '0xa55de93cde5a34c5521b7584022846829cb74366'
  );
  assert.ok(wst, 'Expected HyperLend hHyperEvmWstHYPE in TOKEN_REGISTRY');
  assert.equal(wst.underlyingSymbol, 'wstHYPE');
  assert.ok(khype, 'Expected HyperLend hHyperEvmKHYPE in TOKEN_REGISTRY');
  assert.equal(khype.underlyingSymbol, 'kHYPE');
});
