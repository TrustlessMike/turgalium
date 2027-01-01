import {
  ComputeBudgetProgram, PublicKey, SystemProgram, type Connection, type TransactionInstruction,
  type SimulatedTransactionAccountInfo,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction as createAta, createCloseAccountInstruction,
  createSyncNativeInstruction, getAssociatedTokenAddressSync as ata, TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { checkStrategyPrograms, guardInstruction, positionAddress, positionInstruction, STRATEGY_PROGRAMS, type ProgramPair } from './strategy-programs.js';
import { ALLOWED_LEGS, ASSETS, KAMINO_PRIME, settlementAsset, type LegKey, type StrategyKey } from './strategy-policy.js';
import { buildEarn, buildSwap, uiAmount, type Trade } from './strategy-venues.js';
import { quantity, readPositions, strategyKey, type StrategyStep } from './strategy-plans.js';
import { lookupTables, mainnetRead, requireReview, ReviewError, simulateReview, walletKey } from './strategy-rpc.js';

export function parseStep(id:StrategyKey,raw:unknown):StrategyStep {
  requireReview(!!raw && typeof raw==='object' && !Array.isArray(raw), 'Select a strategy step.');
  const {asset,action,amountRaw,expectedPosition}=raw as StrategyStep;
  requireReview(ALLOWED_LEGS[id].includes(asset) && ['deposit','withdraw','recover'].includes(action),
    'This token is not available for the selected strategy.');
  requireReview(typeof amountRaw==='string' && /^[1-9]\d{0,19}$/.test(amountRaw) &&
    BigInt(amountRaw)<=0xffff_ffff_ffff_ffffn && typeof expectedPosition==='string' &&
    /^(0|[1-9]\d{0,19})$/.test(expectedPosition) && BigInt(expectedPosition)<=0xffff_ffff_ffff_ffffn,
    'Invalid token amount or expected balance.');
  const limit = settlementAsset(id)==='SOL' ? 1_000_000_000_000_000n : 100_000_000_000_000n;
  requireReview(action==='deposit' ? BigInt(amountRaw)<=limit : BigInt(amountRaw)<=BigInt(expectedPosition),
    'Amount exceeds strategy limits or available tokens.');
  return {asset,action,amountRaw,expectedPosition};
}

async function requestTrade(rpc:Connection,owner:PublicKey,id:StrategyKey,asset:LegKey,amount:bigint,redeem:boolean) {
  const source=settlementAsset(id);
  try {
    if (asset==='kamino_usdc') return await (await import('./strategy-reserve.js')).buildReserve(rpc,owner,amount,redeem);
    if (asset==='jupiter_lend_usdc' || asset==='kamino_prime_usdc') return await buildEarn(owner,asset,amount,redeem);
    return await buildSwap(owner,redeem?asset:source,redeem?source:asset,amount);
  } catch (e) {
    const msg=e instanceof Error ? e.message : '';
    if (/^(Jupiter|Kamino|This (amount|route)|The amount|Invalid (response|Kamino)|Missing lending|Lending amount|Venue account|Unsupported lending)/.test(msg)
      && !msg.includes('://')) throw new ReviewError(msg.slice(0,180));
    throw new ReviewError('The provider could not quote this amount. Try again or withdraw the original tokens.');
  }
}

const mintOf=(asset:keyof typeof ASSETS)=>new PublicKey(ASSETS[asset].mint);
export type Settlement = {
  owner: PublicKey; id: StrategyKey; step: StrategyStep; positionBefore: bigint; legBefore: bigint; sourceBefore: bigint;
  slot: number; trade:Trade|null; programs?:ProgramPair;
};
export function settlementInstructions(s:Settlement) {
  const {owner,id,step,legBefore,sourceBefore,slot,trade,programs}=s;
  const amount=BigInt(step.amountRaw);
  const deposit=step.action==='deposit', recovery=step.action==='recover';
  const source=settlementAsset(id), baseMint=mintOf(source), legMint=mintOf(step.asset);
  const base=ata(baseMint,owner),liquid=ata(legMint,owner);
  const position=positionAddress(owner,id,legMint,programs);
  requireReview(s.positionBefore===BigInt(step.expectedPosition) && (deposit || s.positionBefore>=amount),
    'Your position has changed. Refresh before making another transaction.');
  const ixs:TransactionInstruction[]=[
    ComputeBudgetProgram.setComputeUnitLimit({units:recovery ? 160000 : 1000000}),
    ComputeBudgetProgram.setComputeUnitPrice({microLamports:5000}),
    createAta(owner,liquid,owner,legMint),
  ];
  if (!recovery) ixs.push(createAta(owner,base,owner,baseMint));
  const positionMeta={owner,strategy:id,liquid,mint:legMint};
  if (!deposit) ixs.push(positionInstruction({...positionMeta,action:'withdraw',amount},programs));
  if (trade && !recovery) {
    if (deposit && source==='SOL') {
      ixs.push(SystemProgram.transfer({fromPubkey:owner,toPubkey:base,lamports:amount}),createSyncNativeInstruction(base));
    }
    const limits={
      owner,source:deposit?base:liquid,destination:deposit?liquid:base,expires:BigInt(slot+150),
      beforeIn:deposit ? sourceBefore+(source==='SOL'?amount:0n) : legBefore+amount,
      beforeOut:deposit ? legBefore : sourceBefore, maxDebit:amount,minCredit:trade.minimum,
    };
    if (trade.refresh) ixs.push(trade.refresh);
    ixs.push(guardInstruction({...limits,phase:'before'},programs),trade.instruction,
      guardInstruction({...limits,phase:'after'},programs));
    if (deposit) ixs.push(positionInstruction({...positionMeta,action:'deposit-output',
      baseline:legBefore,amount:trade.minimum},programs));
    if (source==='SOL' && sourceBefore===0n) ixs.push(createCloseAccountInstruction(base,owner,owner));
  } else requireReview(recovery, 'The reviewed venue instruction is missing.');
  return {ixs,base,liquid,position,baseMint,legMint};
}

function simulatedQuantity(info:SimulatedTransactionAccountInfo|null,key:PublicKey,owner:PublicKey,mint:PublicKey) {
  if (!info) return 0n;
  requireReview(info.data[1]==='base64','Simulation returned invalid token data.');
  return quantity({...info, data:Buffer.from(info.data[0],'base64'),owner:new PublicKey(info.owner)},key,owner,mint);
}

export async function prepareLeg(rpc:Connection, owner:PublicKey, id:StrategyKey, step:StrategyStep,
    cluster:keyof typeof STRATEGY_PROGRAMS='mainnet') {
  const programs=STRATEGY_PROGRAMS[cluster];
  const status=await checkStrategyPrograms(rpc,cluster);
  requireReview(status.active,'Strategy programs are not verified on this network. Wallet signing is paused.');
  const amount=BigInt(step.amountRaw), deposit=step.action==='deposit', recovery=step.action==='recover';
  const source=settlementAsset(id), sourceMint=mintOf(source), mint=mintOf(step.asset);
  const pos=positionAddress(owner,id,mint,programs), legAta=ata(mint,owner), baseAta=ata(sourceMint,owner);
  const [snapshot,rent]=await Promise.all([
    rpc.getMultipleAccountsInfoAndContext([owner,pos,legAta,baseAta],{commitment:'confirmed',minContextSlot:status.slot}),
    rpc.getMinimumBalanceForRentExemption(165),
  ]);
  const [wallet,pInfo,lInfo,bInfo]=snapshot.value;
  requireReview(wallet && wallet.owner.equals(SystemProgram.programId) && !wallet.executable && !wallet.data.length,
    'This wallet needs native SOL for account rent and network fees.');
  const positionBefore=quantity(pInfo,pos,owner,mint),legBefore=quantity(lInfo,legAta,owner,mint);
  const sourceBefore=recovery?0n:quantity(bInfo,baseAta,owner,sourceMint);
  requireReview(positionBefore===BigInt(step.expectedPosition),
    'The strategy balance changed after your review. Refresh before continuing.');
  if (deposit && source==='USDC') requireReview(sourceBefore>=amount,'Insufficient USDC in your wallet.');
  if (!deposit) requireReview(positionBefore>=amount,'Insufficient tokens in this strategy.');
  const rentLamports=(!lInfo ? rent : 0) + (!recovery && !bInfo ? rent : 0) +
    (deposit && !pInfo?.owner.equals(TOKEN_PROGRAM_ID) ? Math.max(0,rent-(pInfo?.lamports??0)) : 0);
  const debit=deposit && source==='SOL' ? amount : 0n;
  const required=debit+BigInt(rentLamports+25000);
  requireReview(BigInt(wallet.lamports)>=required, 'Keep at least '+uiAmount(required,9)+' SOL available for this step, rent and fees.');
  const trade=recovery?null:await requestTrade(rpc,owner,id,step.asset,amount,!deposit);
  const {ixs}=settlementInstructions({owner,id,step,positionBefore,legBefore,sourceBefore,
    slot:snapshot.context.slot,trade,programs});
  const tables=await lookupTables(rpc,trade?.lookupTables??[],[owner,pos,legAta,baseAta,mint,sourceMint,
    TOKEN_PROGRAM_ID, SystemProgram.programId,new PublicKey(KAMINO_PRIME)]);
  const {result,accounts}=await simulateReview({rpc,owner,instructions:ixs,tables,
    minContextSlot:snapshot.context.slot,minimumRemaining:BigInt(wallet.lamports)-required,watch:[pos,legAta,baseAta]});
  const positionAfter=simulatedQuantity(accounts[0],pos,owner,mint);
  const legAfter=simulatedQuantity(accounts[1],legAta,owner,mint);
  const minimum=trade?.minimum??amount;
  requireReview(deposit ? positionAfter>=positionBefore+minimum && legAfter===legBefore :
    positionAfter===positionBefore-amount && legAfter===legBefore+(recovery?amount:0n),
    'Simulation did not match the reviewed change to your strategy balance.');
  const wrapped=source==='SOL' && sourceBefore>0n;
  if (!recovery && (source==='USDC'||wrapped)) {
    const baseAfter=simulatedQuantity(accounts[2],baseAta,owner,sourceMint);
    requireReview(deposit ? baseAfter===sourceBefore-(source==='SOL'?0n:amount) : baseAfter>=sourceBefore+minimum,
      'Simulation did not match the reviewed wallet limits.');
  }
  const input=ASSETS[deposit?source:step.asset],output=ASSETS[recovery||deposit?step.asset:source];
  return {...result,ownerAddress:owner.toBase58(),strategyId:id,step,position:pos.toBase58(),cluster,
    inputSymbol:input.symbol,outputSymbol:!deposit&&!recovery&&wrapped?'wSOL':output.symbol,
    inputUi:uiAmount(amount,input.decimals), expectedUi:uiAmount(trade?.expected??amount,output.decimals),
    minimumUi:uiAmount(minimum,output.decimals),minimumRaw:String(minimum),expectedRaw:String(trade?.expected??amount),
    positionBefore:String(positionBefore),legBefore:String(legBefore),sourceBefore:String(sourceBefore),
    expiresSlot:snapshot.context.slot+150,rentLamports,protocolFeeBps:0,venue:trade?.venue??'Direct token withdrawal'};
}

export async function prepareStep(body:Record<string,unknown>) {
  const owner=walletKey(body.ownerAddress),id=strategyKey(body.strategyId);
  const step=parseStep(id,body.step);
  return mainnetRead(rpc=>prepareLeg(rpc,owner,id,step));
}


export async function prepareLendingDeposit(ownerAddress:string,id:'jupiter_lend_usdc'|'kamino_usdc',amountRaw:string) {
  const owner=walletKey(ownerAddress);
  return mainnetRead(async rpc=>{
    const [holding]=await readPositions(rpc,owner,id);
    const step=parseStep(id,{asset:id,action:'deposit',amountRaw,expectedPosition:holding?.raw??'0'});
    return prepareLeg(rpc,owner,id,step);
  });
}
