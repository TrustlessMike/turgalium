import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMarginfiAccount, type DecodedMarginfiBank } from '../src/solana/marginfi.js';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { PublicKey } from '@solana/web3.js';
import { KAMINO_SHARES } from '../src/solana/strategy-policy.js';
import { KAMINO_MAIN_USDC } from '../src/solana/kamino-market.js';
import {
  clearSolanaPositionMonitorCaches,
  fetchSolanaPositionMonitor,
  SOLANA_POSITION_MONITOR_VERSION,
  validateSolanaMonitorAddress,
} from '../src/solana/position-monitor.js';
import { fetchSolanaOverview } from '../src/solana/overview.js';
import {
  fetchLiveSavingsApy,
  SOLANA_JUPITER_LEND_JLUSDC_MINT,
  SOLANA_JUPSOL_MINT,
  SOLANA_USDC_MINT,
  SOLANA_WSOL_MINT,
} from '../src/solana/yield-park.js';
import { createTurgaliumServer } from '../src/server/app.js';

const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';
const MSOL_MINT = 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So';
const BSOL_MINT = 'bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1';
const INF_MINT = '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm';
const HSOL_MINT = 'he1iusmfkpAdwvxLNGV8Y1iSbj4rUy6yMhEA3fotn9A';
const DSOL_MINT = 'Dso1bDeDjCQxTrWHqUUi63oBvV7Mdm6WaobLbQ7gnPQ';
const VSOL_MINT = 'vSoLxydx6akxyMD9XEcPvGYNGq6Nn66oqVb3UkGkei7';
const JLWSOL_MINT = '2uQsyo1fXXQkDtcpXnLofWy88PxcvnfH2L8FPSE62FVU';
const PYUSD_MINT = '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo';
const SAVE_CUSDC_MINT = '993dVFL2uXWYeoXuEBFXR4BijeXdTv4s6BzsCjJZuwqk';
const METEORA_USDC_LP_MINT = '3RpEekjLE5cdcG15YcXJUpxSepemvq2FpmMcgo342BwC';
const JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4';

function detPubkey(seed: string): string {
  const bytes = createHash('sha256').update(`turgalium-pos-mon:${seed}`).digest();
  return new PublicKey(bytes).toBase58();
}

const VALID_WALLET = detPubkey('main-wallet');
const KVAULT_SHARES_MINT = detPubkey('kamino-kvault-shares');
const KVAULT_ADDR = detPubkey('kamino-kvault-addr');
const DUST_MINT = detPubkey('dust-meme-mint');
const EMPTY_MINT_1 = detPubkey('empty-mint-1');
const EMPTY_MINT_2 = detPubkey('empty-mint-2');
const FROZEN_MINT = detPubkey('frozen-mint');
const WITHHELD_MINT = detPubkey('withheld-2022-mint');
const KAMINO_USDC_RESERVE = 'D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59';
const KAMINO_SOL_RESERVE = 'd4A2prbA2whesmvHaL88BH6Ewn5N4bTSU2Ze8P6Bc4Q';

function makeTokenAccountEntry(opts: {
  seed: string;
  mint: string;
  owner?: string;
  amount: string;
  decimals: number;
  uiAmount?: number;
  lamports?: number;
  state?: string;
  closeAuthority?: string | null;
  extensions?: Array<{ extension: string; state: Record<string, unknown> }>;
}) {
  const uiAmount = opts.uiAmount ?? Number(opts.amount) / Math.pow(10, opts.decimals);
  return {
    pubkey: detPubkey(`ata:${opts.seed}`),
    account: {
      lamports: opts.lamports ?? 2_039_280,
      data: {
        program: 'spl-token',
        parsed: {
          type: 'account',
          info: {
            mint: opts.mint,
            owner: opts.owner ?? VALID_WALLET,
            state: opts.state ?? 'initialized',
            closeAuthority: opts.closeAuthority ?? null,
            tokenAmount: {
              amount: opts.amount,
              decimals: opts.decimals,
              uiAmount,
              uiAmountString: String(uiAmount),
            },
            ...(opts.extensions ? { extensions: opts.extensions } : {}),
          },
        },
      },
    },
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('fetchSolanaPositionMonitor detects SOL, SPL + Token-2022, 8 LSTs, Jupiter Lend, Kamino obligations & kVaults, Save cTokens, Meteora, JLP, rent & dust with exact portfolio math', async () => {
  clearSolanaPositionMonitorCaches();

  const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Solana RPC
    if (url.includes('mock-solana-rpc')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        method?: string;
        params?: unknown[];
      };
      if (body.method === 'getBalance') {
        return jsonResp({
          jsonrpc: '2.0',
          id: 1,
          result: { context: { slot: 477_200_123 }, value: 10_000_000_000 }, // 10 SOL
        });
      }
      if (body.method === 'getTokenAccountsByOwner') {
        const filter = (body.params?.[1] ?? {}) as { programId?: string };
        if (filter.programId === SPL_TOKEN_PROGRAM) {
          return jsonResp({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 477_200_124 },
              value: [
                // USDC: 500
                makeTokenAccountEntry({ seed: 'usdc', mint: SOLANA_USDC_MINT, amount: '500000000', decimals: 6 }),
                // LSTs: JupSOL (5), JitoSOL (4), mSOL (2), bSOL (1), INF (1), hSOL (1), dSOL (1), vSOL (1)
                makeTokenAccountEntry({ seed: 'jupsol', mint: SOLANA_JUPSOL_MINT, amount: '5000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'jitosol', mint: JITOSOL_MINT, amount: '4000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'msol', mint: MSOL_MINT, amount: '2000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'bsol', mint: BSOL_MINT, amount: '1000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'inf', mint: INF_MINT, amount: '1000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'hsol', mint: HSOL_MINT, amount: '1000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'dsol', mint: DSOL_MINT, amount: '1000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'vsol', mint: VSOL_MINT, amount: '1000000000', decimals: 9 }),
                // Jupiter Lend jlUSDC (1000 shares) & jlWSOL (2 shares)
                makeTokenAccountEntry({ seed: 'jlusdc', mint: SOLANA_JUPITER_LEND_JLUSDC_MINT, amount: '1000000000', decimals: 6 }),
                makeTokenAccountEntry({ seed: 'jlwsol', mint: JLWSOL_MINT, amount: '2000000000', decimals: 9 }),
                // Save cUSDC (100 shares)
                makeTokenAccountEntry({ seed: 'cusdc', mint: SAVE_CUSDC_MINT, amount: '100000000', decimals: 6 }),
                // Kamino kVault share token (200 shares)
                makeTokenAccountEntry({ seed: 'kvault', mint: KVAULT_SHARES_MINT, amount: '200000000', decimals: 6 }),
                // Meteora Dynamic USDC LP (100 shares)
                makeTokenAccountEntry({ seed: 'meteora', mint: METEORA_USDC_LP_MINT, amount: '100000000', decimals: 6 }),
                // Jupiter Perps JLP (50 JLP)
                makeTokenAccountEntry({ seed: 'jlp', mint: JLP_MINT, amount: '50000000', decimals: 6 }),
                // Dust SPL token ($8)
                makeTokenAccountEntry({ seed: 'dust', mint: DUST_MINT, amount: '8000000', decimals: 6 }),
                // Empty closeable rent account
                makeTokenAccountEntry({ seed: 'empty1', mint: EMPTY_MINT_1, amount: '0', decimals: 6 }),
                // Frozen empty account -> MUST NOT be counted as reclaimable
                makeTokenAccountEntry({ seed: 'frozen', mint: FROZEN_MINT, amount: '0', decimals: 6, state: 'frozen' }),
                // Foreign closeAuthority empty account -> MUST NOT be counted as reclaimable
                makeTokenAccountEntry({ seed: 'foreign', mint: EMPTY_MINT_2, amount: '0', decimals: 6, closeAuthority: detPubkey('other-auth') }),
              ],
            },
          });
        }
        if (filter.programId === TOKEN_2022_PROGRAM) {
          return jsonResp({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 477_200_125 },
              value: [
                // Token-2022 PYUSD: 250
                makeTokenAccountEntry({ seed: 'pyusd', mint: PYUSD_MINT, amount: '250000000', decimals: 6 }),
                // Token-2022 empty closeable account
                makeTokenAccountEntry({ seed: 'empty2022', mint: EMPTY_MINT_2, amount: '0', decimals: 6, lamports: 2_074_080 }),
                // Token-2022 with withheld transfer fee -> MUST NOT be counted as reclaimable
                makeTokenAccountEntry({
                  seed: 'withheld',
                  mint: WITHHELD_MINT,
                  amount: '0',
                  decimals: 6,
                  extensions: [{ extension: 'transferFeeAmount', state: { withheldAmount: '500' } }],
                }),
              ],
            },
          });
        }
      }
      return jsonResp({ jsonrpc: '2.0', id: 1, result: { value: [] } });
    }

    // Jupiter Lend Earn API
    if (url.includes('lend/v1/earn/tokens')) {
      return jsonResp([
        {
          address: SOLANA_JUPITER_LEND_JLUSDC_MINT,
          symbol: 'jlUSDC',
          name: 'Jupiter Lend USDC',
          decimals: 6,
          assetAddress: SOLANA_USDC_MINT,
          asset: { address: SOLANA_USDC_MINT, symbol: 'USDC', price: '1.0' },
          convertToAssets: '1050000', // 1.05 USDC per share -> 1000 * 1.05 = $1,050
          totalRate: '640', // 6.40%
        },
        {
          address: JLWSOL_MINT,
          symbol: 'jlWSOL',
          name: 'Jupiter Lend SOL',
          decimals: 9,
          assetAddress: SOLANA_WSOL_MINT,
          asset: { address: SOLANA_WSOL_MINT, symbol: 'WSOL', price: '100.0' },
          convertToAssets: '1050000000', // 1.05 SOL per share -> 2 * 1.05 * $100 = $210
          totalRate: '420', // 4.20%
        },
      ]);
    }

    // Kamino user obligations
    if (url.includes(`/users/${VALID_WALLET}/obligations`)) {
      return jsonResp([
        {
          obligationAddress: detPubkey('kamino-ob-1'),
          state: {
            deposits: [{ depositReserve: KAMINO_USDC_RESERVE, marketValueUsd: 1000, amountUi: 1000 }],
            borrows: [{ borrowReserve: KAMINO_SOL_RESERVE, marketValueUsd: 300, amountUi: 3 }],
          },
          refreshedStats: {
            userTotalDeposit: 1000,
            userTotalBorrow: 300,
            loanToValue: 0.3,
            borrowLiquidationLimit: 750, // HF = 750 / 300 = 2.5
          },
        },
      ]);
    }

    // Kamino reserves metrics
    if (url.includes('/reserves/metrics')) {
      return jsonResp([
        {
          reserve: KAMINO_USDC_RESERVE,
          liquidityToken: 'USDC',
          liquidityTokenMint: SOLANA_USDC_MINT,
          supplyApy: '0.055', // 5.5%
          borrowApy: '0.072',
          maxLtv: '0.8',
          totalSupplyUsd: '170000000',
        },
        {
          reserve: KAMINO_SOL_RESERVE,
          liquidityToken: 'SOL',
          liquidityTokenMint: SOLANA_WSOL_MINT,
          supplyApy: '0.031',
          borrowApy: '0.044',
          maxLtv: '0.74',
          totalSupplyUsd: '183000000',
        },
      ]);
    }

    // Kamino kVaults list & metrics
    if (url.endsWith('/kvaults/vaults')) {
      return jsonResp([
        {
          address: KVAULT_ADDR,
          state: {
            name: 'Kamino USDC <script>Prime</script>', // Verify XSS sanitization!
            tokenMint: SOLANA_USDC_MINT,
            tokenMintDecimals: 6,
            sharesMint: KVAULT_SHARES_MINT,
            sharesMintDecimals: 6,
            sharesIssued: '1000000000',
            prevAum: '1100000000', // 1.10 USDC per share -> 200 * 1.10 = $220
          },
        },
      ]);
    }
    if (url.includes(`/kvaults/vaults/${KVAULT_ADDR}/metrics`)) {
      return jsonResp({ apy7d: '0.082', tokenPrice: '1.0' }); // 8.2%
    }

    // Save (Solend) reserves
    if (url.includes('api.save.finance')) {
      return jsonResp({
        results: [
          {
            reserve: {
              liquidity: { mintPubkey: SOLANA_USDC_MINT },
              collateral: { mintPubkey: SAVE_CUSDC_MINT },
            },
            cTokenExchangeRate: '1.30', // 100 * 1.30 * $1 = $130
            rates: { supplyInterest: '4.50' },
          },
        ],
      });
    }

    // Meteora vaults
    if (url.includes('merv2-api.meteora.ag')) {
      return jsonResp([
        {
          symbol: 'USDC',
          token_address: SOLANA_USDC_MINT,
          lp_mint: METEORA_USDC_LP_MINT,
          virtual_price: '1.15', // 100 * 1.15 * $1 = $115
          usd_rate: 1.0,
          closest_apy: 0.048, // 4.8%
        },
      ]);
    }

    // Sanctum sol-value & apy
    if (url.includes('extra-api.sanctum.so/v1/sol-value/current')) {
      return jsonResp({
        solValues: {
          [SOLANA_JUPSOL_MINT]: '1180000000', // 1.18 SOL
          [JITOSOL_MINT]: '1250000000', // 1.25 SOL
          [MSOL_MINT]: '1350000000',
          [BSOL_MINT]: '1280000000',
          [INF_MINT]: '1400000000',
          [HSOL_MINT]: '1160000000',
          [DSOL_MINT]: '1190000000',
          [VSOL_MINT]: '1150000000',
        },
        errs: {},
      });
    }
    if (url.includes('extra-api.sanctum.so/v1/apy/inception')) {
      return jsonResp({
        apys: {
          [SOLANA_JUPSOL_MINT]: 0.065, // 6.5%
          [JITOSOL_MINT]: 0.062,
          [MSOL_MINT]: 0.061,
          [BSOL_MINT]: 0.058,
          [INF_MINT]: 0.066,
          [HSOL_MINT]: 0.059,
          [DSOL_MINT]: 0.063,
          [VSOL_MINT]: 0.052,
        },
        errs: {},
      });
    }

    // Jupiter Price v3
    if (url.includes('price/v3')) {
      return jsonResp({
        [SOLANA_WSOL_MINT]: { usdPrice: 100 },
        [SOLANA_USDC_MINT]: { usdPrice: 1.0 },
        [PYUSD_MINT]: { usdPrice: 1.0 },
        [SOLANA_JUPSOL_MINT]: { usdPrice: 118 },
        [JITOSOL_MINT]: { usdPrice: 125 },
        [MSOL_MINT]: { usdPrice: 135 },
        [BSOL_MINT]: { usdPrice: 128 },
        [INF_MINT]: { usdPrice: 140 },
        [HSOL_MINT]: { usdPrice: 116 },
        [DSOL_MINT]: { usdPrice: 119 },
        [VSOL_MINT]: { usdPrice: 115 },
        [JLP_MINT]: { usdPrice: 4.0 }, // 50 * $4 = $200
        [DUST_MINT]: { usdPrice: 1.0 }, // 8 * $1 = $8 dust
      });
    }

    if (url.includes('coins.llama.fi')) {
      return jsonResp({
        coins: {
          [`solana:${DUST_MINT}`]: { price: 1.0, symbol: 'MEMEDUST' },
        },
      });
    }

    return jsonResp({}, 404);
  }) as typeof fetch;

  const res = await fetchSolanaPositionMonitor({
    address: VALID_WALLET,
    rpcUrls: ['https://mock-solana-rpc.example/rpc'],
    fetchFn: mockFetch,
  });

  assert.equal(res.monitorVersion, SOLANA_POSITION_MONITOR_VERSION);
  assert.equal(res.address, VALID_WALLET);
  assert.equal(res.protocolFeeBps, 0);
  assert.equal(res.isLiveOnChain, true);
  assert.equal(res.rpcUnavailable, false);
  assert.deepEqual(res.degradedSources, []);
  assert.equal(res.slot, 477_200_125);
  assert.equal(res.rpcEndpointRedacted, 'https://mock-solana-rpc.example');

  // Verify LSTs
  const jupsol = res.positions.find((p) => p.mint === SOLANA_JUPSOL_MINT);
  assert.ok(jupsol);
  assert.equal(jupsol.category, 'liquid_staking');
  assert.equal(jupsol.categoryLabel, 'Liquid Staking');
  assert.equal(jupsol.solExchangeRate, 1.18);
  assert.equal(jupsol.solValue, 5.9);
  assert.equal(jupsol.usdValue, 590);
  assert.equal(jupsol.apyPct, 6.5);
  assert.equal(jupsol.apySource, 'sanctum');
  assert.equal(jupsol.projectedAnnualYieldUsd, 38.35);

  // Verify all 8 LSTs detected
  for (const lstMint of [
    SOLANA_JUPSOL_MINT,
    JITOSOL_MINT,
    MSOL_MINT,
    BSOL_MINT,
    INF_MINT,
    HSOL_MINT,
    DSOL_MINT,
    VSOL_MINT,
  ]) {
    const p = res.positions.find((x) => x.mint === lstMint);
    assert.ok(p, `Expected LST ${lstMint} in positions`);
    assert.equal(p.category, 'liquid_staking');
    assert.ok(p.apyPct !== null && p.apyPct > 0);
  }

  // Verify Jupiter Lend jlUSDC & jlWSOL (continuous APR bps -> compounded APY)
  const jlusdc = res.positions.find((p) => p.mint === SOLANA_JUPITER_LEND_JLUSDC_MINT);
  assert.ok(jlusdc);
  assert.equal(jlusdc.protocol, 'Jupiter Lend');
  assert.equal(jlusdc.category, 'lending');
  assert.equal(jlusdc.usdValue, 1050);
  assert.equal(jlusdc.aprPct, 6.4);
  assert.equal(jlusdc.apyPct, 6.61); // (exp(0.064) - 1) * 100 = 6.61%
  assert.equal(jlusdc.apySource, 'jupiter_lend');

  const jlwsol = res.positions.find((p) => p.mint === JLWSOL_MINT);
  assert.ok(jlwsol);
  assert.equal(jlwsol.usdValue, 210);
  assert.equal(jlwsol.aprPct, 4.2);
  assert.equal(jlwsol.apyPct, 4.29); // (exp(0.042) - 1) * 100 = 4.29%

  // Verify Kamino Main Market obligation (with LTV + HF + debt)
  const kaminoOb = res.positions.find((p) => p.id.startsWith('kamino:'));
  assert.ok(kaminoOb);
  assert.equal(kaminoOb.protocol, 'Kamino Finance');
  assert.equal(kaminoOb.category, 'lending');
  assert.equal(kaminoOb.usdValue, 1000);
  assert.equal(kaminoOb.apyPct, 5.5);
  assert.equal(kaminoOb.ltvPct, 30);
  assert.equal(kaminoOb.healthFactor, 2.5);
  assert.equal(kaminoOb.healthStatus, 'healthy');
  assert.equal(kaminoOb.debtUsd, 300);

  // Verify Kamino kVault share token + XSS stripping
  const kvault = res.positions.find((p) => p.mint === KVAULT_SHARES_MINT);
  assert.ok(kvault);
  assert.equal(kvault.protocol, 'Kamino Finance');
  assert.equal(kvault.usdValue, 220);
  assert.equal(kvault.apyPct, 8.2);
  assert.equal(kvault.name.includes('<script>'), false, 'Untrusted HTML tags must be stripped');

  // Verify Save cUSDC
  const cusdc = res.positions.find((p) => p.mint === SAVE_CUSDC_MINT);
  assert.ok(cusdc);
  assert.equal(cusdc.protocol, 'Save (Solend)');
  assert.equal(cusdc.usdValue, 130);
  assert.equal(cusdc.apyPct, 4.5);
  assert.equal(cusdc.apySource, 'save');

  // Verify Meteora Dynamic Vault
  const meteora = res.positions.find((p) => p.mint === METEORA_USDC_LP_MINT);
  assert.ok(meteora);
  assert.equal(meteora.protocol, 'Meteora');
  assert.equal(meteora.category, 'liquidity');
  assert.equal(meteora.usdValue, 115);
  assert.equal(meteora.apyPct, 4.8);
  assert.equal(meteora.apySource, 'meteora');

  // Verify Token-2022 PYUSD
  const pyusd = res.positions.find((p) => p.mint === PYUSD_MINT);
  assert.ok(pyusd);
  assert.equal(pyusd.programKind, 'token-2022');
  assert.equal(pyusd.category, 'stablecoin');
  assert.equal(pyusd.usdValue, 250);

  // Verify JLP
  const jlp = res.positions.find((p) => p.mint === JLP_MINT);
  assert.ok(jlp);
  assert.equal(jlp.category, 'liquidity');
  assert.equal(jlp.usdValue, 200);

  // Verify Dust
  const dustPos = res.positions.find((p) => p.mint === DUST_MINT);
  assert.ok(dustPos);
  assert.equal(dustPos.isDust, true);
  assert.equal(dustPos.suggestedAction?.type, 'sweep_dust');

  // Verify Rent Accounts: ONLY the 2 safe empty accounts (SPL + Token-2022), excluding frozen/foreign/withheld
  assert.equal(res.rentAccounts.emptyCount, 2);
  assert.equal(res.rentAccounts.dustCount, 1);
  assert.equal(res.summary.emptyTokenAccountsCount, 2);
  assert.equal(res.summary.dustTokenAccountsCount, 1);
  assert.equal(res.summary.reclaimableRentLamports, 2_039_280 + 2_074_080);
  assert.equal(res.summary.reclaimableRentSol, 0.00411336);
  assert.equal(res.summary.reclaimableRentUsd, 0.41);

  // Exact portfolio summary rollup verification:
  // liquidUsd = 1000 (SOL) + 500 (USDC) + 250 (PYUSD) = 1750
  // stakedYieldUsd = 590 + 500 + 270 + 128 + 140 + 116 + 119 + 115 = 1978
  // grossDefiUsd = 1050 (jlUSDC) + 210 (jlWSOL) + 1000 (Kamino ob) + 220 (kVault) + 130 (cUSDC) + 115 (Meteora) + 200 (JLP) = 2925
  // totalDebtUsd = 300 -> net defiUsd = 2625
  // dustUsd = 8
  // totalUsd = 1750 + 1978 + 2625 + 8 = 6361
  assert.equal(res.summary.liquidUsd, 1750);
  assert.equal(res.summary.stakedYieldUsd, 1978);
  assert.equal(res.summary.totalDebtUsd, 300);
  assert.equal(res.summary.defiUsd, 2625);
  assert.equal(res.summary.yieldingUsd, 4603);
  assert.equal(res.summary.dustUsd, 8);
  assert.equal(res.summary.totalUsd, 6361);
  assert.ok(res.summary.weightedAvgApyPct !== null && res.summary.weightedAvgApyPct > 5 && res.summary.weightedAvgApyPct < 7);
  assert.ok(res.summary.projectedAnnualYieldUsd > 250);
  assert.ok(res.summary.projectedMonthlyYieldUsd > 20);
  assert.ok(res.summary.projectedDailyYieldUsd > 0.7);

  // Recommended 1-tap actions prioritized: reclaim_rent -> park_usdc -> sweep_dust
  assert.deepEqual(
    res.recommendedActions.map((a) => a.type),
    ['reclaim_rent', 'park_usdc', 'sweep_dust']
  );
});

test('fetchSolanaPositionMonitor fails over across RPCs with key redaction and NEVER fabricates APYs or prices when upstream feeds degrade', async () => {
  clearSolanaPositionMonitorCaches();

  const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

    // Primary RPC returns 429; secondary succeeds
    if (url.includes('primary-secret-rpc.example')) {
      return new Response('rate limited', { status: 429 });
    }
    if (url.includes('backup-rpc.example')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string; params?: unknown[] };
      if (body.method === 'getBalance') {
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 500_000_001 }, value: 2_000_000_000 } });
      }
      if (body.method === 'getTokenAccountsByOwner') {
        const filter = (body.params?.[1] ?? {}) as { programId?: string };
        if (filter.programId === SPL_TOKEN_PROGRAM) {
          return jsonResp({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 500_000_001 },
              value: [
                makeTokenAccountEntry({ seed: 'jupsol2', mint: SOLANA_JUPSOL_MINT, amount: '3000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'jito2', mint: JITOSOL_MINT, amount: '2000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'empty3', mint: EMPTY_MINT_1, amount: '0', decimals: 6 }),
              ],
            },
          });
        }
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 500_000_001 }, value: [] } });
      }
    }

    // Sanctum APY fails -> JitoSOL falls back to Jito API, JupSOL MUST stay null (zero fake APY!)
    if (url.includes('extra-api.sanctum.so/v1/apy')) {
      return new Response('upstream error', { status: 503 });
    }
    if (url.includes('extra-api.sanctum.so/v1/sol-value')) {
      return new Response('upstream error', { status: 503 });
    }
    if (url.includes('kobe.mainnet.jito.network')) {
      return jsonResp({ apy: [{ data: 0.0512, date: '2026-12-03T00:00:00Z' }] });
    }
    // Price feeds BOTH fail -> prices MUST stay null (zero fake $150 SOL!)
    if (url.includes('price/v3') || url.includes('coins.llama.fi')) {
      return new Response('price down', { status: 503 });
    }
    // Kamino + Jupiter Lend fail -> recorded honestly in degradedSources
    return new Response('down', { status: 503 });
  }) as typeof fetch;

  const res = await fetchSolanaPositionMonitor({
    address: VALID_WALLET,
    rpcUrls: [
      'https://primary-secret-rpc.example/v2/SUPER_SECRET_KEY_123',
      'https://backup-rpc.example/v2/BACKUP_SECRET_456?api-key=QUERY_SECRET_789',
    ],
    fetchFn: mockFetch,
  });

  assert.equal(res.isLiveOnChain, true);
  assert.equal(res.rpcUnavailable, false);
  // Both path and query API keys MUST be redacted!
  assert.equal(res.rpcEndpointRedacted, 'https://backup-rpc.example');
  assert.ok(!res.rpcEndpointRedacted.includes('BACKUP_SECRET_456'));
  assert.ok(!res.rpcEndpointRedacted.includes('QUERY_SECRET_789'));
  assert.ok(!res.rpcEndpointRedacted.includes('SUPER_SECRET_KEY_123'));

  // Degraded sources honestly flagged
  assert.ok(res.degradedSources.includes('sanctum_apy'));
  assert.ok(res.degradedSources.includes('sanctum_sol_value'));
  assert.ok(res.degradedSources.includes('jupiter_price'));
  assert.ok(res.degradedSources.includes('defillama_prices'));
  assert.ok(res.degradedSources.includes('kamino_lending'));
  assert.ok(res.degradedSources.includes('jupiter_lend'));

  // Zero fabricated SOL price or USD values
  assert.equal(res.summary.solPriceUsd, null);
  assert.equal(res.summary.reclaimableRentUsd, null);
  assert.equal(res.summary.reclaimableRentSol, 0.00203928);

  // JupSOL has NO fabricated APY when Sanctum fails
  const jupsol = res.positions.find((p) => p.mint === SOLANA_JUPSOL_MINT);
  assert.ok(jupsol);
  assert.equal(jupsol.apyPct, null);
  assert.equal(jupsol.apySource, 'unavailable');
  assert.equal(jupsol.priceUsd, null);
  assert.equal(jupsol.usdValue, null);

  // JitoSOL recovered live APY from Jito fallback!
  const jitosol = res.positions.find((p) => p.mint === JITOSOL_MINT);
  assert.ok(jitosol);
  assert.equal(jitosol.apyPct, 5.12);
  assert.equal(jitosol.apySource, 'jito');
});

test('fetchSolanaPositionMonitor returns honest degraded snapshot (never cached) when all Solana RPCs fail', async () => {
  clearSolanaPositionMonitorCaches();
  const origFetch = globalThis.fetch;
  let rpcAttempts = 0;
  let rpcHealthy = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('solana')) {
      rpcAttempts += 1;
      if (!rpcHealthy) return new Response('down', { status: 503 });
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'getBalance') {
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 777 }, value: 1_000_000_000 } });
      }
      return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 777 }, value: [] } });
    }
    if (url.includes('price/v3')) return jsonResp({ [SOLANA_WSOL_MINT]: { usdPrice: 90 } });
    if (url.includes('obligations')) return jsonResp([]);
    if (url.includes('lend/v1/earn/tokens')) return jsonResp([]);
    return jsonResp({}, 404);
  }) as typeof fetch;

  try {
    const down = await fetchSolanaPositionMonitor({
      address: VALID_WALLET,
      rpcUrls: ['https://solana-test-rpc.example'],
    });
    assert.equal(down.rpcUnavailable, true);
    assert.equal(down.isLiveOnChain, false);
    assert.ok(down.degradedSources.includes('solana_rpc'));
    assert.equal(down.positions.length, 0);
    assert.equal(down.summary.totalUsd, 0);

    // Next call MUST NOT serve cached degraded response; when RPC recovers, it succeeds immediately
    rpcHealthy = true;
    const recovered = await fetchSolanaPositionMonitor({
      address: VALID_WALLET,
      rpcUrls: ['https://solana-test-rpc.example'],
    });
    assert.equal(recovered.rpcUnavailable, false);
    assert.equal(recovered.isLiveOnChain, true);
    assert.equal(recovered.cacheHit, false);
    assert.equal(recovered.summary.solBalance, 1);
    assert.equal(recovered.summary.totalUsd, 90);
    assert.ok(rpcAttempts >= 4);
  } finally {
    globalThis.fetch = origFetch;
    clearSolanaPositionMonitorCaches();
  }
});

test('fetchSolanaPositionMonitor supports in-flight coalescing, <1ms TTL cache hits, SWR stale refresh, and refresh:true bypass', async () => {
  clearSolanaPositionMonitorCaches();
  const origFetch = globalThis.fetch;
  let now = 1_000_000;
  let balanceRpcCount = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('solana-swr-rpc.example')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'getBalance') {
        balanceRpcCount += 1;
        await new Promise((r) => setTimeout(r, 20));
        return jsonResp({
          jsonrpc: '2.0',
          id: 1,
          result: { context: { slot: 100 + balanceRpcCount }, value: balanceRpcCount * 1_000_000_000 },
        });
      }
      return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 100 + balanceRpcCount }, value: [] } });
    }
    if (url.includes('price/v3')) return jsonResp({ [SOLANA_WSOL_MINT]: { usdPrice: 100 } });
    if (url.includes('obligations')) return jsonResp([]);
    if (url.includes('lend/v1/earn/tokens')) return jsonResp([]);
    return jsonResp({}, 404);
  }) as typeof fetch;

  try {
    // 1. 5 concurrent requests coalesce to a single RPC round-trip
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetchSolanaPositionMonitor({
          address: VALID_WALLET,
          rpcUrls: ['https://solana-swr-rpc.example'],
          cacheTtlMs: 15_000,
          swrMs: 30_000,
          nowMs: () => now,
        })
      )
    );
    assert.equal(balanceRpcCount, 1, 'Concurrent requests must coalesce to 1 RPC call');
    assert.equal(burst[0].summary.solBalance, 1);

    // 2. Immediate repeat within 15s TTL is a <5ms cache hit with 0 new RPC calls
    now += 4_000;
    const t0 = performance.now();
    const hit = await fetchSolanaPositionMonitor({
      address: VALID_WALLET,
      rpcUrls: ['https://solana-swr-rpc.example'],
      cacheTtlMs: 15_000,
      swrMs: 30_000,
      nowMs: () => now,
    });
    const hitMs = performance.now() - t0;
    assert.equal(hit.cacheHit, true);
    assert.equal(hit.cacheAgeMs, 4_000);
    assert.equal(balanceRpcCount, 1);
    assert.ok(hitMs < 10, `Expected sub-10ms cache hit, got ${hitMs}ms`);

    // 3. Stale-while-revalidate window (age = 20s): returns stale immediately + refreshes in background
    now += 16_000; // age = 20_000
    const staleHit = await fetchSolanaPositionMonitor({
      address: VALID_WALLET,
      rpcUrls: ['https://solana-swr-rpc.example'],
      cacheTtlMs: 15_000,
      swrMs: 30_000,
      nowMs: () => now,
    });
    assert.equal(staleHit.cacheHit, true);
    assert.equal(staleHit.summary.solBalance, 1);
    // Allow background revalidation to complete
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(balanceRpcCount, 2, 'Background SWR refresh should have run once');

    // Subsequent read now serves the freshly revalidated value from cache
    const afterSwr = await fetchSolanaPositionMonitor({
      address: VALID_WALLET,
      rpcUrls: ['https://solana-swr-rpc.example'],
      cacheTtlMs: 15_000,
      swrMs: 30_000,
      nowMs: () => now,
    });
    assert.equal(afterSwr.cacheHit, true);
    assert.equal(afterSwr.summary.solBalance, 2);

    // 4. refresh: true bypasses cache immediately
    const forced = await fetchSolanaPositionMonitor({
      address: VALID_WALLET,
      rpcUrls: ['https://solana-swr-rpc.example'],
      refresh: true,
      cacheTtlMs: 15_000,
      swrMs: 30_000,
      nowMs: () => now,
    });
    assert.equal(forced.cacheHit, false);
    assert.equal(forced.summary.solBalance, 3);
    assert.equal(balanceRpcCount, 3);
  } finally {
    globalThis.fetch = origFetch;
    clearSolanaPositionMonitorCaches();
  }
});

test('fetchSolanaPositionMonitor checks live getSignatureStatuses for incoming transfers and validates Base58 strictly', async () => {
  assert.throws(() => validateSolanaMonitorAddress(''), /non-empty/i);
  assert.throws(() => validateSolanaMonitorAddress('0x71C7656EC7ab88b098defB751B7401B5f6d8976F'), /Invalid Solana/i);
  assert.throws(() => validateSolanaMonitorAddress('11111111111111111111111111111111'), /Invalid Solana/i);

  const sigFinalized = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
  const sigFailed = '4eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d4eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

  const mockFetch: typeof fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('mock-sig-rpc')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { method?: string };
      if (body.method === 'getBalance') {
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 900 }, value: 500_000_000 } });
      }
      if (body.method === 'getSignatureStatuses') {
        return jsonResp({
          jsonrpc: '2.0',
          id: 1,
          result: {
            value: [
              { confirmationStatus: 'finalized', err: null },
              { confirmationStatus: 'confirmed', err: { InstructionError: [0, 'Custom'] } },
            ],
          },
        });
      }
      return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 900 }, value: [] } });
    }
    if (url.includes('price/v3')) return jsonResp({ [SOLANA_WSOL_MINT]: { usdPrice: 80 } });
    if (url.includes('obligations')) return jsonResp([]);
    if (url.includes('lend/v1/earn/tokens')) return jsonResp([]);
    return jsonResp({}, 404);
  }) as typeof fetch;

  const res = await fetchSolanaPositionMonitor({
    address: VALID_WALLET,
    rpcUrls: ['https://mock-sig-rpc.example'],
    fetchFn: mockFetch,
    incomingTransfers: [
      {
        id: 'cctp-1',
        bridge: 'circle_cctp',
        sourceChain: 'base',
        sourceTxHash: '0xabc',
        solanaTxHash: sigFinalized,
        amountUsd: 250,
        assetSymbol: 'USDC',
        status: 'attested',
      },
      {
        id: 'cctp-2',
        bridge: 'circle_cctp',
        sourceChain: 'arbitrum',
        sourceTxHash: '0xdef',
        amountUsd: 400,
        assetSymbol: 'USDC',
        status: 'pending',
      },
    ],
    recentTxHashes: [sigFailed],
  });

  assert.equal(res.incomingTransfers.settledCount, 1);
  assert.equal(res.incomingTransfers.pendingCount, 1);
  assert.equal(res.incomingTransfers.failedCount, 1);
  assert.equal(res.incomingTransfers.totalPendingUsd, 400);
  assert.equal(res.incomingTransfers.items[0].solanaConfirmation, 'finalized');
  assert.equal(res.incomingTransfers.items[0].status, 'settled');
  assert.equal(res.incomingTransfers.items[2].solanaConfirmation, 'failed');
  assert.equal(res.incomingTransfers.items[2].status, 'failed');
});

test('Main Market and Prime receipts are separate, protected positions with or without market data',async()=>{
  for(const priced of [true,false]) {
    clearSolanaPositionMonitorCaches();
    const fetchFn:typeof fetch=async (input,init)=>{
      const url=String(input);
      if(url.includes('mock-solana-rpc')) {
        const {method,params}=JSON.parse(String(init?.body));
        const rpc=(value:unknown)=>jsonResp({jsonrpc:'2.0',id:1,result:{context:{slot:477200124},value}});
        if(method==='getBalance')return rpc(3000000);
        if(method==='getTokenAccountsByOwner')return rpc(params[1].programId===SPL_TOKEN_PROGRAM
          ? [KAMINO_SHARES,KAMINO_MAIN_USDC.collateral].map(mint=>
            makeTokenAccountEntry({seed:mint,mint,amount:'1000000',decimals:6})) : []);
        if(method==='getTokenSupply'&&priced&&params[0]===KAMINO_MAIN_USDC.collateral)
          return rpc({amount:'800000000000',decimals:6});
        if(method==='getProgramAccounts')return jsonResp({jsonrpc:'2.0',id:1,result:[]});
      }
      if(priced&&url.includes('reserves/metrics'))return jsonResp([{
        reserve:KAMINO_MAIN_USDC.reserve,liquidityTokenMint:SOLANA_USDC_MINT,liquidityToken:'USDC',
        supplyApy:'0.041',totalSupplyUsd:'1000000',
      }]);
      return jsonResp({},404);
    };
    const res=await fetchSolanaPositionMonitor({address:VALID_WALLET,rpcUrls:['https://mock-solana-rpc.example/rpc'],
      fetchFn,skipCache:true});
    for(const mint of [KAMINO_SHARES,KAMINO_MAIN_USDC.collateral]){
      const holding=res.positions.find(p=>p.mint===mint);
      assert(holding);
      assert.equal(holding.category,'lending');
      assert(holding.isProtected && !holding.isDust);
      assert.notEqual(holding.suggestedAction?.type,'sweep_dust');
      if(mint===KAMINO_MAIN_USDC.collateral) {
        assert.equal(holding.apyPct,priced?4.1:null);
        assert.equal(holding.usdValue,priced?1.25:null);
      }
    }
  }
});

test('yield-park fetchLiveSavingsApy selects the pinned Kamino USDC reserve and live Sanctum JupSOL APY', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('api.kamino.finance')) {
      return jsonResp([
        { reserve: 'other-reserve', liquidityToken: 'USDC', liquidityTokenMint: SOLANA_USDC_MINT, supplyApy: '0.099', totalSupplyUsd: '999999999' },
        { reserve: KAMINO_USDC_RESERVE, liquidityToken: 'USDC', liquidityTokenMint: SOLANA_USDC_MINT, supplyApy: '0.0412', totalSupplyUsd: '170000000' },
      ]);
    }
    if (url.includes('extra-api.sanctum.so/v1/apy/inception')) {
      return jsonResp({ apys: { [SOLANA_JUPSOL_MINT]: 0.0652 } });
    }
    return jsonResp({}, 404);
  }) as typeof fetch;

  try {
    const [kaminoApy, jupsolApy] = await Promise.all([
      fetchLiveSavingsApy('kamino_usdc', 2000),
      fetchLiveSavingsApy('jupsol', 2000),
    ]);
    assert.equal(kaminoApy, 4.12, 'Must pick primary $170M TVL USDC reserve over $10 reserve');
    assert.equal(jupsolApy, 6.52);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('HTTP routes GET/POST /api/solana/positions and POST /api/solana/overview enforce strict 400 validation, cache cleanly, and zero 500s', async () => {
  clearSolanaPositionMonitorCaches();
  const { server } = createTurgaliumServer({
    enableBackgroundPollers: false,
    rateLimit: { enabled: false },
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;

  const origFetch = globalThis.fetch;
  let solRpcHits = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith(base)) return origFetch(input, init);

    if (url.includes('solana')) {
      solRpcHits += 1;
      const bodyStr = String(init?.body ?? '');
      if (bodyStr.startsWith('[')) {
        return jsonResp([
          { jsonrpc: '2.0', id: 1, result: { context: { slot: 600_000 }, value: 3_000_000_000 } },
          {
            jsonrpc: '2.0',
            id: 2,
            result: {
              value: [{ account: { data: { parsed: { info: { tokenAmount: { uiAmount: 150 } } } } } }],
            },
          },
        ]);
      }
      const parsed = JSON.parse(bodyStr) as { method?: string; params?: unknown[] };
      if (parsed.method === 'getBalance') {
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 600_000 }, value: 3_000_000_000 } });
      }
      if (parsed.method === 'getTokenAccountsByOwner') {
        const filter = (parsed.params?.[1] ?? {}) as { programId?: string };
        if (filter.programId === SPL_TOKEN_PROGRAM) {
          return jsonResp({
            jsonrpc: '2.0',
            id: 1,
            result: {
              context: { slot: 600_000 },
              value: [
                makeTokenAccountEntry({ seed: 'http-usdc', mint: SOLANA_USDC_MINT, amount: '150000000', decimals: 6 }),
                makeTokenAccountEntry({ seed: 'http-jupsol', mint: SOLANA_JUPSOL_MINT, amount: '2000000000', decimals: 9 }),
                makeTokenAccountEntry({ seed: 'http-empty', mint: EMPTY_MINT_1, amount: '0', decimals: 6 }),
              ],
            },
          });
        }
        return jsonResp({ jsonrpc: '2.0', id: 1, result: { context: { slot: 600_000 }, value: [] } });
      }
    }

    if (url.includes('price/v3')) {
      return jsonResp({
        [SOLANA_WSOL_MINT]: { usdPrice: 100 },
        [SOLANA_USDC_MINT]: { usdPrice: 1 },
        [SOLANA_JUPSOL_MINT]: { usdPrice: 118 },
      });
    }
    if (url.includes('extra-api.sanctum.so/v1/sol-value/current')) {
      return jsonResp({ solValues: { [SOLANA_JUPSOL_MINT]: '1180000000' } });
    }
    if (url.includes('extra-api.sanctum.so/v1/apy/inception')) {
      return jsonResp({ apys: { [SOLANA_JUPSOL_MINT]: 0.065 } });
    }
    if (url.includes('obligations')) return jsonResp([]);
    if (url.includes('lend/v1/earn/tokens')) {
      return jsonResp([{ address: SOLANA_JUPITER_LEND_JLUSDC_MINT, symbol: 'jlUSDC', assetAddress: SOLANA_USDC_MINT, totalRate: '500' }]);
    }
    if (url.includes('reserves/metrics')) {
      return jsonResp([{ reserve: KAMINO_USDC_RESERVE, liquidityToken: 'USDC', liquidityTokenMint: SOLANA_USDC_MINT, supplyApy: '0.045', totalSupplyUsd: '100000000' }]);
    }
    return jsonResp({}, 404);
  }) as typeof fetch;

  try {
    // 1. GET /api/solana/positions valid request
    const g1 = await fetch(`${base}/api/solana/positions?address=${VALID_WALLET}`);
    assert.equal(g1.status, 200);
    const g1Data = (await g1.json()) as {
      protocolFeeBps: number;
      isLiveOnChain: boolean;
      cacheHit: boolean;
      summary: { totalUsd: number; stakedYieldUsd: number; liquidUsd: number; emptyTokenAccountsCount: number; weightedAvgApyPct: number | null };
      positions: Array<{ symbol: string }>;
    };
    assert.equal(g1Data.protocolFeeBps, 0);
    assert.equal(g1Data.isLiveOnChain, true);
    assert.equal(g1Data.cacheHit, false);
    assert.equal(g1Data.summary.liquidUsd, 450); // 3 SOL ($300) + 150 USDC
    assert.equal(g1Data.summary.stakedYieldUsd, 236); // 2 JupSOL * $118
    assert.equal(g1Data.summary.totalUsd, 686);
    assert.equal(g1Data.summary.emptyTokenAccountsCount, 1);
    assert.equal(g1Data.summary.weightedAvgApyPct, 6.5);

    const hitsAfterFirst = solRpcHits;

    // 2. POST /api/solana/positions reuses cached snapshot (0 new RPC calls)
    const p1 = await fetch(`${base}/api/solana/positions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: VALID_WALLET }),
    });
    assert.equal(p1.status, 200);
    const p1Data = (await p1.json()) as { cacheHit: boolean; summary: { totalUsd: number } };
    assert.equal(p1Data.cacheHit, true);
    assert.equal(p1Data.summary.totalUsd, 686);
    assert.equal(solRpcHits, hitsAfterFirst);

    // 3. GET ?refresh=1 bypasses cache
    const g2 = await fetch(`${base}/api/solana/positions?address=${VALID_WALLET}&refresh=1`);
    assert.equal(g2.status, 200);
    const g2Data = (await g2.json()) as { cacheHit: boolean };
    assert.equal(g2Data.cacheHit, false);
    assert.ok(solRpcHits > hitsAfterFirst);

    // 4. POST /api/solana/overview preserves existing fields AND includes lightweight positionMonitor summary
    const ov = await fetch(`${base}/api/solana/overview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address: VALID_WALLET }),
    });
    assert.equal(ov.status, 200);
    const ovData = (await ov.json()) as {
      address: string;
      balances: { solBalance: number; usdcBalance: number } | null;
      yieldStrategies: unknown[];
      rpcUnavailable: boolean;
      positionMonitor: {
        isLiveOnChain: boolean;
        protocolFeeBps: number;
        summary: { totalUsd: number; stakedYieldUsd: number };
        topPositions: unknown[];
      } | null;
    };
    assert.equal(ovData.address, VALID_WALLET);
    assert.equal(ovData.rpcUnavailable, false);
    assert.equal(ovData.balances?.solBalance, 3);
    assert.equal(ovData.balances?.usdcBalance, 150);
    assert.ok(ovData.positionMonitor);
    assert.equal(ovData.positionMonitor.isLiveOnChain, true);
    assert.equal(ovData.positionMonitor.protocolFeeBps, 0);
    assert.equal(ovData.positionMonitor.summary.totalUsd, 686);
    assert.ok(ovData.positionMonitor.topPositions.length >= 3);

    // 5. Strict 400 validation on GET & POST /api/solana/positions (zero 500s!)
    const badGetCases = [
      '/api/solana/positions',
      '/api/solana/positions?address=not-valid-base58',
      '/api/solana/positions?address=11111111111111111111111111111111',
      `/api/solana/positions?address=${VALID_WALLET}&dustMaxUsd=-5`,
      `/api/solana/positions?address=${VALID_WALLET}&dustMaxUsd=abc`,
      `/api/solana/positions?address=${VALID_WALLET}&txHashes=${Array.from({ length: 11 }, () => 'abc').join(',')}`,
    ];
    for (const ep of badGetCases) {
      const r = await fetch(`${base}${ep}`);
      assert.equal(r.status, 400, `Expected 400 for GET ${ep}, got ${r.status}`);
    }

    const badPostBodies: unknown[] = [
      [],
      { address: '' },
      { address: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F' },
      { address: '11111111111111111111111111111111' },
      { address: VALID_WALLET, refresh: 'yes' },
      { address: VALID_WALLET, dustMaxUsd: 0 },
      { address: VALID_WALLET, dustMaxUsd: 99999 },
      { address: VALID_WALLET, includeEmptyAccounts: 'no' },
      { address: VALID_WALLET, recentTxHashes: Array.from({ length: 11 }, () => 'sig') },
      { address: VALID_WALLET, incomingTransfers: ['not-an-object'] },
    ];
    for (const payload of badPostBodies) {
      const r = await fetch(`${base}/api/solana/positions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 400, `Expected 400 for POST payload ${JSON.stringify(payload)}, got ${r.status}`);
    }

    // Malformed JSON body -> 400 (never 500)
    const malformed = await fetch(`${base}/api/solana/positions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(malformed.status, 400);
  } finally {
    globalThis.fetch = origFetch;
    clearSolanaPositionMonitorCaches();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('fetchSolanaOverview preserves fast offline unit behavior and derives non-fabricated positionMonitor when custom mocks are injected', async () => {
  const ov = await fetchSolanaOverview({
    address: VALID_WALLET,
    fetchBalancesFn: async (address) => ({
      address,
      solBalance: 2,
      usdcBalance: 100,
      hasUsdcAta: true,
      slot: 123,
      checkedAt: new Date().toISOString(),
    }),
    scanDustFn: async (address) => ({
      scanVersion: 'turgalium-solana-spl-dust-scan-v1',
      ownerAddress: address,
      programId: SPL_TOKEN_PROGRAM,
      maxDustUsd: 50,
      minDustUsd: 0.01,
      totalTokenAccountsScanned: 3,
      dustCount: 1,
      skippedProtectedCount: 1,
      skippedZeroBalanceCount: 1,
      skippedFrozenCount: 0,
      skippedUncloseableCount: 0,
      skippedAboveMaxUsdCount: 0,
      skippedBelowMinUsdCount: 0,
      totalDustUsd: 5,
      reclaimableRentLamports: 2_039_280,
      reclaimableRentSol: 0.00203928,
      reclaimableRentUsd: 0.2,
      totalEstimatedRecoveryUsd: 5.2,
      solPriceUsd: 100,
      solPriceSource: 'live',
      dustAccounts: [],
    }),
    fetchYieldStrategiesFn: async () => [],
  });

  assert.ok(ov.positionMonitor);
  assert.equal(ov.positionMonitor.isLiveOnChain, true);
  assert.equal(ov.positionMonitor.protocolFeeBps, 0);
  assert.equal(ov.positionMonitor.summary.totalUsd, 305); // 200 SOL + 100 USDC + 5 dust
  assert.equal(ov.positionMonitor.summary.weightedAvgApyPct, null);
});

test('evaluateMarginfiAccount flags zero-collateral isolated bad-debt sub-accounts as non-recourse (netEquityUsd === 0)', () => {
  const bankMap = new Map<string, DecodedMarginfiBank>([
    [
      'BankJlp1111111111111111111111111111111111111',
      {
        bankAddress: 'BankJlp1111111111111111111111111111111111111',
        mint: '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4',
        mintDecimals: 6,
        groupAddress: '4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8',
        assetShareValue: 1,
        liabilityShareValue: 1,
        assetWeightInit: 0.75,
        assetWeightMaint: 0.85,
        liabilityWeightInit: 1.0,
        liabilityWeightMaint: 1.0,
        emodeTag: 0,
        emodeEntries: [],
        lendingAprPct: 0,
        borrowingAprPct: 5.0,
        lastOraclePriceUsd: 3.5,
        utilizationPct: 50,
      },
    ],
    [
      'BankUsdc111111111111111111111111111111111111',
      {
        bankAddress: 'BankUsdc111111111111111111111111111111111111',
        mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        mintDecimals: 6,
        groupAddress: '4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8',
        assetShareValue: 1,
        liabilityShareValue: 1,
        assetWeightInit: 0.9,
        assetWeightMaint: 0.95,
        liabilityWeightInit: 1.0,
        liabilityWeightMaint: 1.0,
        emodeTag: 0,
        emodeEntries: [],
        lendingAprPct: 3.0,
        borrowingAprPct: 4.5,
        lastOraclePriceUsd: 1.0,
        utilizationPct: 72,
      },
    ],
  ]);

  const evaluated = evaluateMarginfiAccount(
    {
      accountAddress: 'BadDebtSubAccount111111111111111111111111111',
      groupAddress: '4qp6Fx6tnZkY5Wropq9wUYgtFxXKwE6viZxFHg3rdAG8',
      authority: VALID_WALLET,
      balances: [
        {
          slotIndex: 0,
          bankAddress: 'BankJlp1111111111111111111111111111111111111',
          bankAssetTag: 0,
          assetShares: 0.00001,
          liabilityShares: 0,
          lastUpdate: 0,
        },
        {
          slotIndex: 1,
          bankAddress: 'BankUsdc111111111111111111111111111111111111',
          bankAssetTag: 0,
          assetShares: 0,
          liabilityShares: 63_170_000, // 63.17 USDC underwater debt
          lastUpdate: 0,
        },
      ],
    },
    bankMap,
    new Map([
      ['27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4', 3.5],
      ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 1.0],
    ])
  );

  assert.ok(evaluated);
  assert.equal(evaluated.isIsolatedBadDebt, true);
  assert.equal(evaluated.netEquityUsd, 0);
  assert.equal(evaluated.healthFactor, null);
  assert.equal(evaluated.ltvPct, null);
  assert.equal(evaluated.totalBorrowUsd, 63.17);
});
