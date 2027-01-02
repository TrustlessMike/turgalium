import {
  KaminoMarket, KaminoObligation, MultiplyObligation, ObligationTypeTag, getCurrentLedgerInstant,
  getDepositWithLeverageIxs, getWithdrawWithLeverageIxs, initUserMetadata, type SwapInputs,
} from '@kamino-finance/klend-sdk';
import { address, createNoopSigner, createSolanaRpc, none, type Address, type Instruction } from '@solana/kit';
import { Decimal } from 'decimal.js';
import {
  ComputeBudgetProgram, PublicKey, TransactionInstruction, VersionedTransaction, type Connection,
} from '@solana/web3.js';
import {createAssociatedTokenAccountIdempotentInstruction as createAta} from '@solana/spl-token';
import {KAMINO_MAIN_SOL_RESERVE, KAMINO_MAIN_JUPSOL_RESERVE, KAMINO_MAIN_MARKET, WSOL_MINT, JUPSOL_MINT} from './kamino-market.js';
import {VENUE,uiAmount} from './strategy-policy.js';
import {checkStrategyPrograms,positionInstruction,STRATEGY_PROGRAMS} from './strategy-programs.js';
import {lookupTables,mainnetRead,ReviewError,requireReview,simulateReview,walletKey} from './strategy-rpc.js';
import {buildSwap,quoteSwap,type Trade} from './strategy-venues.js';
import {multiplyAddress,readGuarded} from './strategy-guarded.js';
import {verifyMultiplyTransaction} from './strategy-verifier.js';
import {quantity} from './strategy-plans.js';

const marketId=address(KAMINO_MAIN_MARKET),collId=address(KAMINO_MAIN_JUPSOL_RESERVE),debtId=address(KAMINO_MAIN_SOL_RESERVE);
const mint=address(JUPSOL_MINT),sol=address(WSOL_MINT);
const noop=address(PublicKey.default.toBase58());
const marketLut='FGMSBiyVE8TvZcdQnZETAAKw28tkQJ2ccZy6pyp95URb';
const unit=new Decimal(1_000_000_000);
const toKit=(ix:TransactionInstruction):Instruction=>({
  programAddress:address(ix.programId.toBase58()),data:ix.data,
  accounts:ix.keys.map(k=>({address:address(k.pubkey.toBase58()),role:k.isSigner?(k.isWritable?3:2):(k.isWritable?1:0)})),
});
function toWeb(ix:Instruction,owner:PublicKey) {
  return new TransactionInstruction({programId:new PublicKey(ix.programAddress),data:Buffer.from(ix.data??[]),
    keys:(ix.accounts??[]).map(k=>{
      const pubkey=new PublicKey(k.address);
      requireReview(k.role<2||pubkey.equals(owner),'Unexpected lending signer.');
      return {pubkey,isSigner:k.role>=2,isWritable:!!(k.role&1)};
    })});
}

type LoanAction = 'open-loop' | 'close-loop' | 'close-wallet';

export async function multiplyInstructions(rpc:Connection,owner:PublicKey,
    v:Awaited<ReturnType<typeof readGuarded>>,action:LoanAction) {
  const opening=action==='open-loop';
  const authority=createNoopSigner(address(owner.toBase58()));
  const client=createSolanaRpc(rpc.rpcEndpoint);
  const market=await KaminoMarket.load(client,marketId,400);
  requireReview(market && market.programId===VENUE.klend,'Kamino lending market is unavailable.');
  const coll=market.getReserveByAddress(collId),debt=market.getReserveByAddress(debtId);
  requireReview(coll && debt && coll.getLiquidityMint()===mint && debt.getLiquidityMint()===sol &&
    coll.hasValidOraclePrice() && debt.hasValidOraclePrice(),'Kamino could not verify the SOL and jupSOL prices.');
  const group=market.getPreferredElevationGroupForBorrowPair(coll,debt);
  const risk=market.getElevationGroup(group);
  const instant=await getCurrentLedgerInstant(client,'confirmed');
  const price=coll.getOracleMarketPrice().div(debt.getOracleMarketPrice());
  const type=new MultiplyObligation(mint,sol,address(VENUE.klend),79);
  const obligationId=await type.toPda(marketId,authority.address);
  requireReview(obligationId===v.obligation.toBase58(),'Lending position does not match the connected wallet.');
  const apr=debt.calculateBorrowAPR(instant,market.state.referralFeeBps);
  const borrowApy=100*Math.expm1(apr);
  const account=v.debtData ? KaminoObligation.fromAccountData(new Map([[marketId,market]]),obligationId,v.debtData,instant) : null;
  const prefix:Instruction[]=[];
  const position={owner,strategy:'guarded-jupsol' as const,mint:v.mint,liquid:v.liquid};
  if(opening) {
    requireReview(!account && !v.hasDebt && v.held>0n && v.canOpen && v.signal &&
      v.signal.apy-borrowApy>=0.55,'The current spread or wallet holding period does not permit new borrowing.');
    requireReview(risk.allowNewLoans===1 && risk.debtReserve===debtId && risk.ltvPct>100*(6.5/7.5) &&
      risk.liquidationThresholdPct>risk.ltvPct,'Kamino lending limits no longer support this position.');
    if(!v.liquidExists)prefix.push(toKit(createAta(owner,v.liquid,owner,v.mint)));
    prefix.push(toKit(positionInstruction({...position,action:'withdraw',amount:v.held})));
    const [metadata,existing]=await market.getUserMetadata(authority.address);
    if(!existing)prefix.push(initUserMetadata({userLookupTable:noop},{
      owner:authority,feePayer:authority,userMetadata:metadata,referrerUserMetadata:none(),
      rent:address('SysvarRent111111111111111111111111111111111'),systemProgram:noop,
    }));
  } else {
    requireReview(account && account.state.owner===authority.address && account.state.lendingMarket===marketId &&
      account.obligationTag===1 && account.deposits.size===1 && account.borrows.size===1 &&
      account.deposits.has(collId) && account.borrows.has(debtId),
      'No matching jupSOL Multiply position is available to close.');
  }
  // The SDK can wrap a wallet SOL reserve on exit. Supply zero extra SOL,
  // require a fully funding swap, and refuse to touch pre-existing wrapped SOL.
  requireReview(v.wrappedBefore===0n,'Unwrap your existing wSOL before changing this loan.');
  const input=opening?'SOL':'jupsol',output=opening?'jupsol':'SOL';
  function swapSize(x:SwapInputs) {
    requireReview(x.inputMint===(opening?sol:mint) && x.outputMint===(opening?mint:sol) &&
      x.inputAmountLamports.isPositive(),'Unexpected leverage swap.');
    return BigInt(x.inputAmountLamports.ceil().toFixed(0));
  }
  const trades:Trade[]=[];
  const params={
    owner:authority,kaminoMarket:market,collReserveAddress:collId,debtReserveAddress:debtId,referrer:none<Address>(),
    currentLedgerInstant:instant,selectedTokenMint:mint,slippagePct:new Decimal(0.5),quoteBufferBps:new Decimal(10),
    // This prefix is counted by the SDK when it sets the flash repay instruction index.
    scopeRefreshIx:prefix,useV2Ixs:true,logger:()=>{},
    budgetAndPriorityFeeIxs:[toKit(ComputeBudgetProgram.setComputeUnitLimit({units:1350000})),
      toKit(ComputeBudgetProgram.setComputeUnitPrice({microLamports:5000}))],
    quoter:async (x:SwapInputs)=>{
      const n=swapSize(x);
      const quote=await quoteSwap(input,output,n);
      return {priceAInB:new Decimal(quote.expected.toString()).div(n.toString())};
    },
    swapper:async (x:SwapInputs)=>{
      const n=swapSize(x);
      requireReview(x.inputAmountLamports.isInteger() && x.minOutAmountLamports && x.minOutAmountLamports.isPositive(),
        'Kamino did not specify a repayment bound.');
      const t=await buildSwap(owner,input,output,n);
      requireReview(new Decimal(String(t.minimum)).gte(x.minOutAmountLamports),
        'The swap would not cover loan repayment. Refresh for a new quote.');
      trades.push(t);
      return [{preActionIxs:[],swapIxs:[toKit(t.instruction)],lookupTables:[],
        quote:{priceAInB:new Decimal(String(t.expected)).div(String(n))}}];
    },
  };
  const initial=new Decimal(String(v.held)).div(unit);
  const deposited=account?.getDepositAmountByReserve(coll)??new Decimal(0);
  const borrowed=account?.getBorrowAmountByReserve(debt)??new Decimal(0);
  const [out]=opening ? await getDepositWithLeverageIxs({...params,obligation:type,flashBorrowType:'coll',
    obligationTypeTagOverride:ObligationTypeTag.Multiply,elevationGroupOverride:group,rollOver:false,
    depositAmount:initial,priceDebtToColl:new Decimal(1).div(price),targetLeverage:new Decimal(7.5)}) :
    await getWithdrawWithLeverageIxs({...params,obligation:account!,flashBorrowType:'debt',
      deposited,borrowed,withdrawAmount:deposited,priceCollToDebt:price,isClosingPosition:true,userSolBalanceLamports:0});
  requireReview(!!out && trades.length===1, 'Kamino did not produce an atomic transaction.');
  const instructions=out.ixs.map(ix=>toWeb(ix,owner));
  const swapRaw=BigInt(out.swapInputs.inputAmountLamports.toFixed(0));
  const minimum=opening?0n:BigInt(deposited.mul(unit).floor().toFixed(0))-swapRaw;
  if(opening) {
    const available=market.getMaxLeverageBorrowableAmount(coll,debt,instant,true);
    requireReview(available.gte(String(swapRaw)), 'Insufficient liquidity for this loan.');
  } else {
    requireReview(minimum>0n,'This position needs manual repayment on Kamino.');
    if(action==='close-loop') {
      // Allow for the reserve's final lamport rounding when redeeming cTokens.
      instructions.push(positionInstruction({...position,action:'deposit-output',amount:minimum>1n?minimum-1n:minimum,baseline:v.liquidBefore}));
    }
  }
  if(action==='close-wallet') {
    const {guard,vault}=STRATEGY_PROGRAMS.mainnet;
    const forbidden=[guard,vault,v.position];
    requireReview(instructions.every(ix=>forbidden.every(key=>
      !ix.programId.equals(key) && !ix.keys.some(meta=>meta.pubkey.equals(key)))),
      'Wallet repayment must be independent of both strategy programs.');
  }
  const tables=await lookupTables(rpc,[marketLut,...trades[0].lookupTables],
    [owner,v.position,v.liquid,v.wrapped,v.obligation]);
  return {instructions,tables,borrowApy,liquidationPct:risk.liquidationThresholdPct,price,market,instant,
    swapRaw,swapMin:trades[0].minimum,swapExpected:trades[0].expected,borrowed,deposited,
    minimum:minimum>1n?minimum-1n:minimum};
}

export async function prepareMultiply(body:Record<string,unknown>) {
  const owner=walletKey(body.ownerAddress);
  const action=body.action;
  requireReview((action==='open-loop' && body.acceptLiquidationRisk===true) ||
    action==='close-loop' || action==='close-wallet',
    'Review and explicitly accept the liquidation risk to borrow.');
  return mainnetRead(rpc=>prepareLoanOnMainnet(rpc,owner,action,body))
    .catch(e=>{if(e instanceof ReviewError)throw e;throw new ReviewError('Unable to simulate this Kamino loan.');});
}

// mainnetRead verifies genesis for every RPC. Only the wallet-only exit has no Turgalium instructions.
export async function prepareLoanOnMainnet(rpc:Connection,owner:PublicKey,action:LoanAction,body:Record<string,unknown>) {
  const opening=action==='open-loop',walletExit=action==='close-wallet';
  if(walletExit) {
    requireReview(body.expectedObligation===multiplyAddress(owner).toBase58() &&
      body.expectedPosition===undefined && body.acceptLiquidationRisk!==true,
      'Review the connected wallet’s Kamino loan before repaying directly.');
  } else {
    requireReview((await checkStrategyPrograms(rpc,'mainnet')).active,
      'Strategy programs are unverified. For an existing loan, choose repayment to your wallet.');
  }
  const v=await readGuarded(rpc,owner,{withRates:opening,walletExit});
  requireReview((walletExit || body.expectedPosition===String(v.held)) && (opening?v.canOpen:v.hasDebt),
    'Signal or position changed. Review your current borrowing conditions.');
  return simulateMultiply(rpc,owner,v,action);
}

export async function simulateMultiply(rpc:Connection,owner:PublicKey,
    v:Awaited<ReturnType<typeof readGuarded>>,action:LoanAction) {
  const opening=action==='open-loop',walletExit=action==='close-wallet';
  const plan=await multiplyInstructions(rpc,owner,v,action);
  const {result,accounts,remaining}=await simulateReview({
    rpc,owner,instructions:plan.instructions,tables:plan.tables,minContextSlot:v.slot,
    minimumRemaining:v.balance-40000000n,watch:walletExit?[v.obligation,v.liquid]:[v.obligation,v.liquid,v.position],
  });
  const [obligation,liquid,pos]=accounts;
  const after=obligation?KaminoObligation.fromAccountData(new Map([[marketId,plan.market]]),
    address(v.obligation.toBase58()),Buffer.from(obligation.data[0],'base64'),plan.instant):null;
  let loan=plan.borrowed,collateral=plan.deposited;
  if(opening) {
    requireReview(after && after.state.owner===owner.toBase58() && after.deposits.size===1 &&
      after.borrows.size===1 && after.deposits.has(collId) && after.borrows.has(debtId) && !pos,
      'Simulation did not open the expected jupSOL loan.');
    // The quote's reserve snapshot predates the simulated loan. Reading an
    // accrued balance at that earlier slot can understate the new principal.
    // Use the post-simulation obligation's recorded debt, including fees.
    const principal=KaminoObligation.getBorrowAmount(after.getObligationLiquidityByReserve(debtId));
    requireReview(principal.gte(String(plan.swapRaw)) && principal.lte(new Decimal(String(plan.swapRaw)).mul('1.01')),
      'Simulated debt does not match the reviewed SOL borrowing amount.');
    loan=principal.div(unit);
    collateral=after.getDepositAmountByReserve(plan.market.getReserveByAddress(collId)!);
    requireReview(loan.isPositive() && collateral.isPositive() && loan.div(collateral.mul(plan.price)).lte(new Decimal(6.5).div(7.5)),
      'Current prices would exceed the 7.5× leverage limit.');
  } else {
    requireReview(!after || (!after.deposits.size&&!after.borrows.size),'Simulation left debt outstanding.');
    if(!walletExit)requireReview(pos && quantity({...pos,data:Buffer.from(pos.data[0],'base64'),owner:new PublicKey(pos.owner)},
      v.position,owner,v.mint)>=v.held+plan.minimum,'Closing would return too little jupSOL.');
  }
  requireReview(liquid && quantity({...liquid,data:Buffer.from(liquid.data[0],'base64'),owner:new PublicKey(liquid.owner)},
    v.liquid,owner,v.mint)>=v.liquidBefore+(walletExit?plan.minimum:0n),
    'Simulation did not preserve the reviewed wallet balance.');
  const ltv=loan.div(collateral.mul(plan.price));
  const cost=v.balance-remaining;
  const review={...result,strategyId:'guarded-jupsol',ownerAddress:owner.toBase58(),protocolFeeBps:0,cluster:'mainnet',
    action,obligation:v.obligation.toBase58(),position:walletExit?undefined:v.position.toBase58(),
    positionBefore:walletExit?undefined:String(v.held),
    legBefore:String(v.liquidBefore),borrowApy:plan.borrowApy,liquidationPct:plan.liquidationPct,
    ltvPct:ltv.mul(100).toFixed(2),debtSol:loan.toFixed(9,Decimal.ROUND_UP),collateralUi:collateral.toFixed(9,Decimal.ROUND_DOWN),
    leverage:new Decimal(1).div(new Decimal(1).minus(ltv)).toFixed(2),walletCostLamports:Number(cost),
    swapRaw:String(plan.swapRaw),swapMin:String(plan.swapMin),swapExpected:String(plan.swapExpected),
    minimumRaw:String(plan.minimum),minimumUi:uiAmount(plan.minimum,9)};
  if(walletExit) {
    verifyMultiplyTransaction(VersionedTransaction.deserialize(Buffer.from(result.transactionBase64,'base64')),
      review.ownerAddress,review,{action,expectedObligation:v.obligation.toBase58()});
  }
  return review;
}
