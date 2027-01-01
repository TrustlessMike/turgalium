import { KaminoMarket, getCurrentLedgerInstant } from '@kamino-finance/klend-sdk';
import { address, createSolanaRpc } from '@solana/kit';
import { Decimal } from 'decimal.js';
import { PublicKey, SYSVAR_INSTRUCTIONS_PUBKEY, TransactionInstruction, type Connection } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { KAMINO_MAIN_MARKET as market, KAMINO_MAIN_USDC as pool } from './kamino-market.js';
import { SOLANA_USDC_MINT, VENUE, SLIPPAGE_BPS } from './strategy-policy.js';
import { requireReview } from './strategy-rpc.js';
import type { Trade } from './strategy-venues.js';

// Reserve cTokens are transferable to the owner without opening a borrow obligation.
// Never substitute a KVault, post collateral, or give a delegate authority here.
export function reserveInstructions(owner:PublicKey,amount:bigint,redeem:boolean) {
  const programId=new PublicKey(VENUE.klend);
  const meta=(key:PublicKey|string,isWritable=false,isSigner=false)=>({pubkey:new PublicKey(key),isWritable,isSigner});
  const usdc=getAssociatedTokenAddressSync(new PublicKey(SOLANA_USDC_MINT),owner);
  const shares=getAssociatedTokenAddressSync(new PublicKey(pool.collateral),owner);
  // KLend RefreshReserve with only Scope enabled, followed by the exact-amount
  // DepositReserveLiquidity or RedeemReserveCollateral instruction.
  const refresh=new TransactionInstruction({programId,data:Buffer.from('02da8aeb4fc91966','hex'),keys:[
    meta(pool.reserve,true),meta(market),meta(programId),meta(programId),meta(programId),meta(pool.oracle),
  ]});
  const data=Buffer.alloc(16);
  data.write(redeem?'ea75b57db98edc1d':'a9c91e7e06cd6644',0,'hex');
  data.writeBigUInt64LE(amount,8);
  const reserve=meta(pool.reserve,true),supply=meta(pool.supply,true),collateral=meta(pool.collateral,true);
  const instruction=new TransactionInstruction({programId,data,keys:[
    meta(owner,false,true),...(redeem?[meta(market),reserve]:[reserve,meta(market)]),
    meta(pool.authority),meta(SOLANA_USDC_MINT),...(redeem?[collateral,supply]:[supply,collateral]),
    meta(redeem?shares:usdc,true),meta(redeem?usdc:shares,true),
    meta(TOKEN_PROGRAM_ID),meta(TOKEN_PROGRAM_ID),meta(SYSVAR_INSTRUCTIONS_PUBKEY),
  ]});
  return {refresh,instruction};
}

export async function buildReserve(rpc:Connection,owner:PublicKey,amount:bigint,redeem:boolean):Promise<Trade> {
  const client=createSolanaRpc(rpc.rpcEndpoint);
  const klend=await KaminoMarket.load(client,address(market),400);
  requireReview(klend && klend.programId===VENUE.klend && (await klend.getLendingMarketAuthority())===pool.authority,
    'Kamino Main Market is unavailable.');
  const reserve=klend.getReserveByAddress(address(pool.reserve));
  requireReview(reserve && (redeem || reserve.state.config.status===0) && reserve.getLiquidityMint()===SOLANA_USDC_MINT &&
    reserve.getCTokenMint()===pool.collateral && reserve.state.liquidity.supplyVault===pool.supply &&
    reserve.state.config.tokenInfo.scopeConfiguration.priceFeed===pool.oracle, 'Kamino USDC reserve is unavailable.');
  const instant=await getCurrentLedgerInstant(client,'confirmed');
  const rate=reserve.getEstimatedCollateralExchangeRate(instant,klend.state.referralFeeBps);
  requireReview(rate.isFinite() && rate.isPositive() && !rate.isZero(), 'Kamino returned an invalid conversion rate.');
  const raw=new Decimal(amount.toString());
  const expected=BigInt((redeem?raw.div(rate):raw.mul(rate)).floor().toFixed(0));
  const minimum=expected*BigInt(10000-SLIPPAGE_BPS)/10000n;
  requireReview(minimum>0n, 'The amount is too small for Kamino USDC lending.');
  return {...reserveInstructions(owner,amount,redeem),venue:'Kamino Main Market USDC',lookupTables:[],expected,minimum};
}
