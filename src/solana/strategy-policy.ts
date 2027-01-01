// Shared immutable routing identifiers. This module is also bundled for wallet review.
import { KAMINO_MAIN_USDC } from './kamino-market.js';
export const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const SOLANA_WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const SOLANA_JUPSOL_MINT = 'jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v';
export const SOLANA_JITOSOL_MINT = 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn';
export const SOLANA_MSOL_MINT = 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So';
export const SOLANA_INF_MINT = '5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm';
export const SOLANA_HYLOSOL_MINT = 'hy1oXYgrBW6PVcJ4s6s2FKavRdwgWTXdfE69AxT7kPT';
export const SOLANA_JLP_MINT = '27G8MtK7VtTcCHkpASjSDdkWWYfoqT6ggEuKidVJidD4';
export const SOLANA_JUPITER_LEND_JLUSDC_MINT = '9BEcn9aPEmhSPbPQeFGjidRiEKki46fVQDyPpSQXPA2D';
export const KAMINO_PRIME = 'HDsayqAsDWy3QvANGqh2yNraqcD8Fnjgh73Mhb3WRS5E';
export const KAMINO_SHARES = '7D8C5pDFxug58L9zkwK7bCiDg4kD4AygzbcZUmf5usHS';
export const VENUE = {
  jupiter: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4',
  jupiter_lend_usdc: 'jup3YeL8QhtSx1e253b2FDvsMNC87fDrgQZivbrndc9',
  kamino_prime_usdc: 'KvauGMspG5k6rtzrqqn7WNn3oZdyKqLKwK2XWQ8FLjd',
  klend: 'KLend2g3cP87fffoy8q1mQqGKjrxjC8boSyAYavgmjD',
};
export const ASSETS = {
  USDC: {symbol:'USDC',mint:SOLANA_USDC_MINT,decimals:6},
  SOL: {symbol:'SOL',mint:SOLANA_WSOL_MINT,decimals:9},
  jupsol: {symbol:'jupSOL',mint:SOLANA_JUPSOL_MINT,decimals:9},
  jitosol: {symbol:'JitoSOL',mint:SOLANA_JITOSOL_MINT,decimals:9},
  msol: {symbol:'mSOL',mint:SOLANA_MSOL_MINT,decimals:9},
  hylosol: {symbol:'hyloSOL',mint:SOLANA_HYLOSOL_MINT,decimals:9},
  inf: {symbol:'INF',mint:SOLANA_INF_MINT,decimals:9},
  jlp: {symbol:'JLP',mint:SOLANA_JLP_MINT,decimals:6},
  jupiter_lend_usdc: {symbol:'jlUSDC',mint:SOLANA_JUPITER_LEND_JLUSDC_MINT,decimals:6},
  kamino_prime_usdc: {symbol:'Kamino Prime shares',mint:KAMINO_SHARES,decimals:6},
  kamino_usdc: {symbol:'Kamino USDC cTokens',mint:KAMINO_MAIN_USDC.collateral,decimals:6},
} as const;
export type AssetKey = keyof typeof ASSETS;
export type LegKey = Exclude<AssetKey,'SOL'|'USDC'>;
export const LST_KEYS = ['jupsol','jitosol','msol','hylosol','inf'] as const;
export const SLIPPAGE_BPS = 50;

export const POSITIONS = {
  'kelly-alpha': 1, 'vol-harvest': 2, 'sol-lst': 3, 'usdc-core': 4,
  'guarded-jupsol': 5, jupiter_lend_usdc: 6,
  // Namespace 7 is standalone Kamino. The mint seed separates reserve
  // cTokens from Prime shares. Never reuse a (namespace, mint) pair.
  kamino_prime_usdc: 7, kamino_usdc: 7,
} as const;
export type StrategyKey = keyof typeof POSITIONS;


export const MAINNET_GUARD = '267ujdUJhSjmgwcekGchcQwbpCPHRWqmS4yxRnZrjMSe';
export const MAINNET_VAULT = 'DiAmyKuiv5t7F6tqi9uknvW5FyYVJ3E4nkpA4bvJPqYk';
export const ALLOWED_LEGS:Record<StrategyKey,readonly LegKey[]> = {
  'kelly-alpha': ['jlp', 'jupiter_lend_usdc', 'kamino_prime_usdc'],
  'vol-harvest': ['jlp', 'jupiter_lend_usdc', 'kamino_prime_usdc'],
  'usdc-core': ['jupiter_lend_usdc', 'kamino_prime_usdc'],
  'sol-lst': LST_KEYS, 'guarded-jupsol': ['jupsol'],
  jupiter_lend_usdc: ['jupiter_lend_usdc'], kamino_prime_usdc: ['kamino_prime_usdc'],
  kamino_usdc: ['kamino_usdc'],
};

export function validAllocation(id:StrategyKey, legs:readonly {asset:LegKey;weightBps:number}[]) {
  const weights=id==='kelly-alpha'||id==='usdc-core'?[6000,4000]:id==='vol-harvest'?[8500,1500]:
    id==='sol-lst'?[4500,3500,2000]:[10000];
  if (!Object.hasOwn(ALLOWED_LEGS,id) || legs.length!==weights.length ||
      new Set(legs.map(l=>l.asset)).size!==legs.length) return false;
  if ((id==='kelly-alpha'||id==='vol-harvest') && legs[0].asset!=='jlp') return false;
  return legs.every((leg,i)=>leg.weightBps===weights[i] && ALLOWED_LEGS[id].includes(leg.asset));
}
export function settlementAsset(strategy: StrategyKey) {
  return strategy === 'sol-lst' || strategy === 'guarded-jupsol' ? 'SOL' : 'USDC';
}

export function uiAmount(n: bigint, decimals: number) {
  const value = n.toString().padStart(decimals+1,'0');
  return decimals ? (value.slice(0,-decimals)+'.'+value.slice(-decimals)).replace(/\.?0+$/,'') : value;
}
