// Runs in the wallet UI and in the server test suite. Never trust API-provided
// program allowlists, payout accounts, or text descriptions of serialized bytes.
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import { sha256 } from '@noble/hashes/sha256';
import {
  ALLOWED_LEGS, ASSETS, KAMINO_PRIME, MAINNET_GUARD, MAINNET_VAULT, POSITIONS, VENUE,
  settlementAsset, uiAmount,
} from './strategy-policy.js';
import type { prepareLeg } from './strategy-execution.js';
import type { StrategyStep } from './strategy-plans.js';

type Review = Awaited<ReturnType<typeof prepareLeg>>;
const token='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const associated='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const system='11111111111111111111111111111111';
const compute='ComputeBudget111111111111111111111111111111';
const bytes=(id:string)=>new PublicKey(id).toBytes();
const pda=(program:string,...seeds:Uint8Array[])=>PublicKey.findProgramAddressSync(seeds,new PublicKey(program))[0].toBase58();
const hex=(data:Uint8Array)=>Array.from(data,b=>b.toString(16).padStart(2,'0')).join('');
const read=(data:Uint8Array)=>new DataView(data.buffer,data.byteOffset,data.byteLength);
function check(value:unknown,what:string):asserts value {
  if(!value) throw new Error('Pre-sign check failed. Review the '+what+' before retrying.');
}

// Reconciliation must look for the exact message the wallet will receive,
// including when a mobile handoff loses the wallet's response.
function checkReceiptContext(tx:VersionedTransaction,r:Pick<Review,'messageId'|'simulatedSlot'|'lastValidBlockHeight'>) {
  check(Number.isSafeInteger(r.simulatedSlot) && r.simulatedSlot>0 &&
    Number.isSafeInteger(r.lastValidBlockHeight) && r.lastValidBlockHeight>0 &&
    hex(sha256(tx.message.serialize()))===r.messageId,'transaction receipt');
}

export function verifyStrategyTransaction(tx:VersionedTransaction,owner:string,r:Review,step:StrategyStep) {
  const m=tx.message;
  check(m.version===0 && m.header.numRequiredSignatures===1 && m.staticAccountKeys[0].toBase58()===owner &&
    tx.signatures.length===1 && tx.signatures[0].every(b=>b===0),'unsigned wallet transaction');
  check(r.ownerAddress===owner && r.protocolFeeBps===0 && r.cluster==='mainnet' &&
    r.blockhash===m.recentBlockhash && r.expiresAt>Date.now() && r.expiresAt<=Date.now()+60000 &&
    Number.isSafeInteger(r.simulatedSlot) && r.expiresSlot>=r.simulatedSlot && r.expiresSlot<=r.simulatedSlot+150,
    'network and quote expiry');
  check(r.step.action===step.action && r.step.asset===step.asset && r.step.amountRaw===step.amountRaw &&
    r.step.expectedPosition===step.expectedPosition && r.positionBefore===step.expectedPosition &&
    Object.hasOwn(POSITIONS,r.strategyId) && ALLOWED_LEGS[r.strategyId].includes(step.asset) &&
    ['deposit','withdraw','recover'].includes(step.action),'selected strategy');
  const deposit=step.action==='deposit',recovery=step.action==='recover';
  const id=POSITIONS[r.strategyId],source=settlementAsset(r.strategyId);
  const base=ASSETS[source],leg=ASSETS[step.asset],input=deposit?base:leg,output=deposit||recovery?leg:base;
  const ata=(mint:string)=>pda(associated,bytes(owner),bytes(token),bytes(mint));
  const liquid=ata(leg.mint),baseAta=ata(base.mint);
  const position=pda(MAINNET_VAULT,new TextEncoder().encode('tg-position-v2'),bytes(owner),new Uint8Array([id]),bytes(leg.mint));
  const amount=BigInt(step.amountRaw),minimum=BigInt(r.minimumRaw),expected=BigInt(r.expectedRaw);
  const legBefore=BigInt(r.legBefore),baseBefore=BigInt(r.sourceBefore);
  const outputSymbol=!deposit&&!recovery&&source==='SOL'&&baseBefore>0n?'wSOL':output.symbol;
  check(position===r.position && amount>0n && minimum>0n && expected>=minimum && minimum>=expected*9950n/10000n &&
    (!recovery || (amount===minimum && minimum===expected)) && r.inputSymbol===input.symbol &&
    r.inputUi===uiAmount(amount,input.decimals) && r.outputSymbol===outputSymbol &&
    r.minimumUi===uiAmount(minimum,output.decimals) && r.expectedUi===uiAmount(expected,output.decimals),
    'displayed amounts and wallet position');
  const keys=m.staticAccountKeys.map(k=>k.toBase58());
  let n=0;
  function next(program:string,slots:Record<number,string>,accountCount?:number) {
    const ix=m.compiledInstructions[n++];
    check(ix && keys[ix.programIdIndex]===program && (accountCount===undefined||ix.accountKeyIndexes.length===accountCount),
      'instruction order');
    for(const [index,key] of Object.entries(slots)) {
      check(keys[ix.accountKeyIndexes[Number(index)]]===key,'destination or authority');
    }
    return ix.data;
  }
  function checkAta(mint:string) {
    const d=next(associated,{0:owner,1:ata(mint),2:owner,3:mint,4:system,5:token},6);
    check(d.length===1 && d[0]===1,'associated account');
  }
  function transfer() {
    const d=next(MAINNET_VAULT,{0:owner,1:liquid,2:position,3:leg.mint,4:system,5:token},6);
    check(d.length===19 && d[0]===2 && d[1]===(deposit?3:2) && d[2]===id &&
      read(d).getBigUint64(3,true)===(deposit?minimum:amount) && read(d).getBigUint64(11,true)===(deposit?legBefore:0n),
      'strategy transfer');
  }
  function guard(phase:number) {
    const d=next(MAINNET_GUARD,{0:owner,1:deposit?baseAta:liquid,2:deposit?liquid:baseAta},3);
    const limits=[BigInt(r.expiresSlot),deposit?baseBefore+(source==='SOL'?amount:0n):legBefore+amount,
      deposit?legBefore:baseBefore,amount,minimum];
    check(d.length===42 && d[0]===2 && d[1]===phase &&
      limits.every((q,i)=>read(d).getBigUint64(2+8*i,true)===q),'on-chain spending limits');
  }
  const units=next(compute,{},0),price=next(compute,{},0);
  check(units.length===5 && units[0]===2 && read(units).getUint32(1,true)===(recovery?160000:1000000)
    && price.length===9 && price[0]===3 && read(price).getBigUint64(1,true)===5000n &&
    r.feeLamports===(recovery?5800:10000) && Number.isSafeInteger(r.rentLamports) && r.rentLamports>=0 &&
    r.rentLamports<=10000000,'network fees');
  checkAta(leg.mint);
  if (!recovery) checkAta(base.mint);
  if (!deposit) transfer();
  if (!recovery) {
    if (deposit && source==='SOL') {
      const wrap=next(system,{0:owner,1:baseAta},2);
      check(wrap.length===12 && read(wrap).getUint32(0,true)===2 && read(wrap).getBigUint64(4,true)===amount &&
        hex(next(token,{0:baseAta},1))==='11','native SOL transfer');
    }
    const pool=KAMINO_MAIN_USDC;
    if (step.asset==='kamino_usdc') {
      const refresh=next(VENUE.klend,{0:pool.reserve,1:KAMINO_MAIN_MARKET,2:VENUE.klend,3:VENUE.klend,
        4:VENUE.klend,5:pool.oracle},6);
      check(hex(refresh)==='02da8aeb4fc91966','reserve refresh');
    }
    guard(0);
    if (step.asset==='kamino_usdc') {
      const d=next(VENUE.klend,{0:owner,1:deposit?pool.reserve:KAMINO_MAIN_MARKET,
        2:deposit?KAMINO_MAIN_MARKET:pool.reserve,3:pool.authority,4:base.mint,
        5:deposit?pool.supply:leg.mint,6:deposit?leg.mint:pool.supply,7:deposit?baseAta:liquid,
        8:deposit?liquid:baseAta,9:token,10:token,11:'Sysvar1nstructions1111111111111111111111111'},12);
      check(d.length===16 && hex(d.subarray(0,8))===(deposit?'a9c91e7e06cd6644':'ea75b57db98edc1d') &&
        read(d).getBigUint64(8,true)===amount,'reserve operation');
    } else if (step.asset==='jupiter_lend_usdc'||step.asset==='kamino_prime_usdc') {
      const kamino=step.asset==='kamino_prime_usdc';
      const accounts:Record<number,string>=kamino
        ? deposit?{0:owner,1:KAMINO_PRIME,3:base.mint,5:leg.mint,6:baseAta,7:liquid}
          :{0:owner,1:KAMINO_PRIME,5:baseAta,6:base.mint,7:liquid,8:leg.mint}
        :deposit?{0:owner,1:baseAta,2:liquid,3:base.mint,6:leg.mint}
          :{0:owner,1:liquid,2:baseAta,5:base.mint,6:leg.mint};
      const d=next(VENUE[step.asset],accounts);
      const disc=deposit?'f223c68952e1f2b6':kamino?'1383709baadc2239':'b80c569546c461e1';
      check(d.length===16 && hex(d.subarray(0,8))===disc && read(d).getBigUint64(8,true)===amount,'lending operation');
    } else {
      const d=next(VENUE.jupiter,{0:token,1:owner,2:ata(input.mint),3:ata(output.mint),
        4:VENUE.jupiter,5:output.mint,6:VENUE.jupiter,8:VENUE.jupiter});
      check(d.length>=31 && hex(d.subarray(0,8))==='e517cb977ae3ad2a' &&
        read(d).getBigUint64(d.length-19,true)===amount && read(d).getBigUint64(d.length-11,true)===expected &&
        read(d).getUint16(d.length-3,true)===50 && d.at(-1)===0,'Jupiter route');
    }
    guard(1);
    if (deposit) transfer();
    if (source==='SOL' && baseBefore===0n) {
      check(hex(next(token,{0:baseAta,1:owner,2:owner},3))==='09','SOL withdrawal');
    }
  }
  check(n===m.compiledInstructions.length,'additional instructions');
  checkReceiptContext(tx,r);
}

import { KAMINO_MAIN_SOL_RESERVE, KAMINO_MAIN_JUPSOL_RESERVE, KAMINO_MAIN_MARKET, KAMINO_MAIN_USDC,
  JUPSOL_MINT, WSOL_MINT } from './kamino-market.js';
import type {prepareMultiply} from './strategy-multiply.js';

const marketLut='FGMSBiyVE8TvZcdQnZETAAKw28tkQJ2ccZy6pyp95URb';
const cMint='8euYpQt56z9hA2ZcFCQuWK6gAptrLcJuMZ5PtMpUwbuY';
// Solana lookup table entries are append-only. Only resolve the known entries
// in Kamino's market table. Wallet accounts must remain static in the message.
const known:Record<number,string>={
  2:KAMINO_MAIN_MARKET,4:'SysvarRent111111111111111111111111111111111',7:token,8:system,9:VENUE.klend,
  12:JUPSOL_MINT,62:KAMINO_MAIN_SOL_RESERVE,122:KAMINO_MAIN_JUPSOL_RESERVE,135:cMint,143:WSOL_MINT,
};
export function verifyMultiplyTransaction(tx:VersionedTransaction,owner:string,
    r:Awaited<ReturnType<typeof prepareMultiply>>,intent:{
      action:string;expectedPosition?:string;expectedObligation?:string;acceptLiquidationRisk?:boolean;
    }) {
  const m=tx.message;
  checkReceiptContext(tx,r);
  check(m.version===0 && m.header.numRequiredSignatures===1 && m.staticAccountKeys[0].toBase58()===owner &&
    tx.signatures.length===1 && tx.signatures[0].every(n=>n===0) && r.ownerAddress===owner && r.cluster==='mainnet' &&
    r.strategyId==='guarded-jupsol' && r.protocolFeeBps===0 && r.blockhash===m.recentBlockhash &&
    r.expiresAt>Date.now() && r.expiresAt<Date.now()+60000 && r.action===intent.action &&
    r.positionBefore===intent.expectedPosition && r.feeLamports===11750 &&
    Number.isSafeInteger(r.walletCostLamports) && r.walletCostLamports<=40_000_000,'Kamino wallet review');
  const opening=r.action==='open-loop',walletExit=r.action==='close-wallet';
  check(opening ? intent.acceptLiquidationRisk===true && Number(r.leverage)>1 && Number(r.leverage)<=7.5 &&
    Number(r.ltvPct)<Number(r.liquidationPct) : r.action==='close-loop'||walletExit,'loan direction and leverage limit');
  const keys=m.staticAccountKeys.map(k=>k.toBase58());
  for(const field of ['writableIndexes','readonlyIndexes'] as const)
    for(const t of m.addressTableLookups)
      for(const i of t[field])keys.push(t.accountKey.toBase58()===marketLut?known[i]??'':'');
  const U=new TextEncoder();
  const obligation=pda(VENUE.klend,new Uint8Array([1]),new Uint8Array([79]),bytes(owner),
    bytes(KAMINO_MAIN_MARKET),bytes(JUPSOL_MINT),bytes(WSOL_MINT));
  const position=pda(MAINNET_VAULT,U.encode('tg-position-v2'),bytes(owner),new Uint8Array([5]),bytes(JUPSOL_MINT));
  const metadata=pda(VENUE.klend,U.encode('user_meta'),bytes(owner));
  const ata=(mint:string)=>pda(associated,bytes(owner),bytes(token),bytes(mint));
  const liquid=ata(JUPSOL_MINT),wrapped=ata(WSOL_MINT);
  const amount=walletExit?0n:BigInt(r.positionBefore!),input=BigInt(r.swapRaw),expected=BigInt(r.swapExpected),min=BigInt(r.swapMin);
  if(walletExit) {
    check(intent.expectedObligation===obligation && intent.acceptLiquidationRisk!==true &&
      r.position===undefined && r.positionBefore===undefined &&
      !keys.some(k=>k===MAINNET_VAULT || k===MAINNET_GUARD || k===position),'direct repayment destination');
    check(/^\d+\.\d{9}$/.test(r.collateralUi) && /^\d+\.\d{9}$/.test(r.debtSol) &&
      BigInt(r.debtSol.replace('.',''))>0n,'repayment balances');
    const left=BigInt(r.collateralUi.replace('.',''))-input;
    check(left>0n && BigInt(r.minimumRaw)===(left>1n?left-1n:left) &&
      r.minimumUi===uiAmount(BigInt(r.minimumRaw),9),'wallet return');
  } else check(position===r.position,'strategy position');
  check(obligation===r.obligation && input>0n && min>0n && min<=expected &&
    min>=expected*9950n/10000n,'loan address and repayment amount');
  let flashAt=-1,flash=0n;
  const counts=new Map<string,number>();
  const mark=(kind:string)=>counts.set(kind,(counts.get(kind)??0)+1);
  for(const [i,ix] of m.compiledInstructions.entries()) {
    const program=keys[ix.programIdIndex],d=ix.data,h=hex(d.subarray(0,8)),v=read(d);
    const k=(idx:number)=>keys[ix.accountKeyIndexes[idx]];
    const matches=(map:Record<number,string>)=>Object.entries(map).every(([j,key])=>k(Number(j))===key);
    if(program===compute) {
      if(d[0]===2 && d.length===5 && v.getUint32(1,true)===1350000)mark('limit');
      else if(d[0]===3 && d.length===9 && v.getBigUint64(1,true)===5000n)mark('fee');
      else check(false,'loan fee');
    } else if(program===associated) {
      check(hex(d)==='01'&&[JUPSOL_MINT,WSOL_MINT,cMint].includes(k(3))&&
        matches({0:owner,1:ata(k(3)),2:owner,4:system,5:token}),'loan token accounts');
    } else if(!walletExit && program===MAINNET_VAULT) {
      check(matches({0:owner,1:liquid,2:position,3:JUPSOL_MINT,4:system,5:token}) && d.length===19 &&
        d[0]===2&&d[1]===(opening?2:3)&&d[2]===5&&
        v.getBigUint64(3,true)===(opening?amount:BigInt(r.minimumRaw))&&v.getBigUint64(3,true)>0n&&
        v.getBigUint64(11,true)===(opening?0n:BigInt(r.legBefore)),'spot position');
      mark('position');
    } else if(program===system) {
      check(!opening && hex(d)==='020000000000000000000000' && matches({0:owner,1:wrapped}),'unexpected SOL transfer');
    } else if(program===token) {
      check(!opening && ((hex(d)==='11' && k(0)===wrapped) ||
        (hex(d)==='09' && matches({0:wrapped,1:owner,2:owner}))), 'wrapped SOL account');
    } else if(program===VENUE.jupiter) {
      check(h==='e517cb977ae3ad2a' && d.length>=31 && matches({0:token,1:owner,2:opening?wrapped:liquid,
        3:opening?liquid:wrapped,4:VENUE.jupiter,5:opening?JUPSOL_MINT:WSOL_MINT,6:VENUE.jupiter,8:VENUE.jupiter}) &&
        v.getBigUint64(d.length-19,true)===input && v.getBigUint64(d.length-11,true)===expected &&
        v.getUint16(d.length-3,true)===50 && d.at(-1)===0,'loan swap');
      mark('swap');
    } else if(program===VENUE.klend) {
      const market=KAMINO_MAIN_MARKET,coll=KAMINO_MAIN_JUPSOL_RESERVE,debt=KAMINO_MAIN_SOL_RESERVE;
      const base=matches({0:owner,1:obligation,2:market});
      if(h==='87e734a70734d4c1'||h==='b97500cb60f5b4ba') {
        check(matches({0:owner,2:market,3:opening?coll:debt,4:opening?JUPSOL_MINT:WSOL_MINT,6:opening?liquid:wrapped}),
          'flash loan accounts');
        if(h==='87e734a70734d4c1') {
          flashAt=i;flash=v.getBigUint64(8,true);
          check(d.length===16 && flash>0n && flash<=min,'flash loan amount');mark('flash');
        } else {
          check(d.length===17 && d[16]===flashAt && v.getBigUint64(8,true)===flash,'atomic repayment');mark('repay');
        }
      } else if(h==='02da8aeb4fc91966')check(d.length===8 && [coll,debt].includes(k(0)) && k(1)===market,'reserve');
      else if(h==='218493e497c04859')check(d.length===8 && matches({0:market,1:obligation}),'loan account');
      else if(opening && h==='75a9b045c5170fa2')
        check(matches({0:owner,1:owner,2:metadata,3:VENUE.klend}) && d.length===40 && d.subarray(8).every(n=>n===0),'market profile');
      else if(opening && h==='fb0ae74c1b0b9f60')
        check(matches({0:owner,1:owner,2:obligation,3:market,4:JUPSOL_MINT,5:WSOL_MINT,6:metadata}) &&
          hex(d.subarray(8))==='014f','new loan');
      else if(opening && h==='2477fb8122f00793')check(base && d.length===9 && d[8]===2,'lending group');
      else if(opening && h==='d8e0bf1bcc9766af') {
        check(base && matches({4:coll,5:JUPSOL_MINT,9:liquid}) && d.length===16 &&
          v.getBigUint64(8,true)<=flash+amount && v.getBigUint64(8,true)>=flash+amount-1n,'loan collateral');
        mark('collateral');
      } else if(opening && h==='a1808ff5abc7c206') {
        check(/^\d+\.\d{9}$/.test(r.debtSol),'borrow amount precision');
        const recorded=BigInt(r.debtSol.replace('.',''));
        check(base && matches({4:debt,5:WSOL_MINT,8:wrapped}) && d.length===16 && v.getBigUint64(8,true)===input &&
          recorded>=input && recorded*100n<=input*101n,'borrow amount');
        mark('debt');
      } else if(!opening && h==='74aed54cb435d290') {
        check(base && matches({3:debt,4:WSOL_MINT,6:wrapped}) && hex(d.subarray(8))==='ffffffffffffffff','repay all debt');
        mark('debt');
      } else if(!opening && h==='eb34779895c51407') {
        check(base && matches({4:coll,5:JUPSOL_MINT,9:liquid}) && hex(d.subarray(8))==='ffffffffffffffff','release collateral');
        mark('collateral');
      } else check(false,'unexpected Kamino instruction');
    } else check(false,'unexpected loan program');
  }
  check((counts.get('position')??0)===(walletExit?0:1) &&
    ['flash','repay','debt','collateral','swap','fee','limit'].every(k=>counts.get(k)===1),
    'complete loan instructions');
  if(walletExit) {
    const sequence=[...counts.keys()].filter(k=>k!=='fee' && k!=='limit');
    check(sequence.join(',')==='flash,debt,collateral,swap,repay','direct repayment order');
  }
}
