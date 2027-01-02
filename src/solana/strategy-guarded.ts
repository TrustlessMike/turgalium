import {PublicKey, type Connection} from '@solana/web3.js';
import {getAssociatedTokenAddressSync as ata} from '@solana/spl-token';
import {KAMINO_MAIN_MARKET, JUPSOL_MINT, WSOL_MINT} from './kamino-market.js';
import {VENUE,uiAmount} from './strategy-policy.js';
import {fetchRealSolHistoricalSeries,type HistoricalDayRates} from './sol-historical-backtest.js';
import {positionAddress} from './strategy-programs.js';
import {quantity} from './strategy-plans.js';
import {mainnetRead,requireReview,walletKey} from './strategy-rpc.js';

// The historical model can be in a holding period. Always evaluate a fresh
// entry against the wallet's own spot history and the unrounded rate spreads.
export function guardedSignal(days:HistoricalDayRates[],now:number) {
  const last=days.at(-1);
  if(!last||days.length<7)return null;
  const age=now-Date.parse(last.day+'T00:00:00Z');
  if(!Number.isFinite(age)||age<0||age>48*3600000)return null;
  const week=days.slice(-7);
  if(week.some((d,i)=>d.kaminoBorrowSource!=='kamino_reserve' ||
      Date.parse(last.day)-Date.parse(d.day)!==(6-i)*86400000))return null;
  let ema=days[0].jupsol-days[0].kaminoBorrow;
  for(const day of days.slice(1))ema=(ema+day.jupsol-day.kaminoBorrow)/2;
  const spot=last.jupsol-last.kaminoBorrow;
  if(!Number.isFinite(ema)||!Number.isFinite(spot))return null;
  return {asOf:last.day,ema,spot,apy:last.jupsol,entry:ema>=0.7 && spot>=0.55,exit:ema<=0.25 || spot<=0.05};
}

export function multiplyAddress(owner:PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from([1]),Buffer.from([79]),owner.toBuffer(),
    new PublicKey(KAMINO_MAIN_MARKET).toBuffer(),new PublicKey(JUPSOL_MINT).toBuffer(),
    new PublicKey(WSOL_MINT).toBuffer()],new PublicKey(VENUE.klend))[0];
}

export async function readGuarded(rpc:Connection,owner:PublicKey,
    {withRates=true,walletExit=false}:{withRates?:boolean;walletExit?:boolean}={}) {
  const mint=new PublicKey(JUPSOL_MINT),wsol=new PublicKey(WSOL_MINT);
  const position=positionAddress(owner,'guarded-jupsol',mint),obligation=multiplyAddress(owner);
  const liquid=ata(mint,owner),wrapped=ata(wsol,owner);
  const rates=withRates?fetchRealSolHistoricalSeries().then(s=>guardedSignal(s.series,Date.now())).catch(()=>null):null;
  // A wallet exit only needs the outside obligation and wallet accounts. It never spends a position.
  const keys=[obligation,liquid,wrapped,owner];
  if(!walletExit)keys.push(position);
  const snapshot=await rpc.getMultipleAccountsInfoAndContext(keys,'confirmed');
  const [debt,jup,ws,wallet,pos]=snapshot.value;
  requireReview(!debt || debt.owner.toBase58()===VENUE.klend,'Unexpected lending account. Review your wallet.');
  const held=walletExit?0n:quantity(pos,position,owner,mint);
  const last=held&&!debt&&withRates ?
    (await rpc.getSignaturesForAddress(position,{limit:1},'confirmed'))[0] : null;
  const heldDays=last?.blockTime&&!last.err ? Math.max(0,Math.floor((Date.now()/1000-last.blockTime)/86400)) : 0;
  const signal=await rates;
  const canOpen=!!signal?.entry&&!debt&&held>0n&&heldDays>=6;
  return {position,obligation,mint,liquid,wrapped,slot:snapshot.context.slot,liquidExists:!!jup,
    liquidBefore:quantity(jup,liquid,owner,mint),wrappedBefore:quantity(ws,wrapped,owner,wsol),
    balance:BigInt(wallet?.lamports??0),held,heldDays,signal,canOpen,hasDebt:!!debt,debtData:debt?.data};
}

export async function guardedState(body:Record<string,unknown>) {
  const owner=walletKey(body.ownerAddress);
  return mainnetRead(async rpc=>{
    const exitOnly=body.exitOnly===true;
    const v=await readGuarded(rpc,owner,{withRates:!exitOnly,walletExit:exitOnly});
    return {ownerAddress:owner.toBase58(),obligation:v.obligation.toBase58(),signal:v.signal,
      heldDays:v.heldDays,amountUi:uiAmount(v.held,9),amountRaw:String(v.held),canOpen:v.canOpen,
      hasDebt:v.hasDebt,canClose:v.hasDebt && v.wrappedBefore===0n,
      walletExitOnly:exitOnly,wrappedBalance:uiAmount(v.wrappedBefore,9)};
  });
}
