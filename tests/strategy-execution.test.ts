import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Keypair, PublicKey, SystemProgram, TransactionMessage, VersionedTransaction, type Connection,
} from '@solana/web3.js';
import {AccountLayout, getAssociatedTokenAddressSync as ata} from '@solana/spl-token';
import {prepareLeg, parseStep, settlementInstructions} from '../src/solana/strategy-execution.js';
import {guardedSignal, multiplyAddress} from '../src/solana/strategy-guarded.js';
import {type HistoricalDayRates} from '../src/solana/sol-historical-backtest.js';
import {ALLOWED_LEGS, ASSETS, POSITIONS, VENUE, validAllocation, type StrategyKey} from '../src/solana/strategy-policy.js';
import {amountRaw, computeKellyTarget, depositSteps, kellyCheckpoint, rebalanceSteps, redemptionSteps,
  splitAmount, strategyKey, type Holding, type Target} from '../src/solana/strategy-plans.js';
import {checkStrategyPrograms, positionAddress, STRATEGY_PROGRAMS} from '../src/solana/strategy-programs.js';
import {reserveInstructions} from '../src/solana/strategy-reserve.js';
import {findReceipt,messageId,simulateReview,walletKey} from '../src/solana/strategy-rpc.js';
import {verifyStrategyTransaction} from '../src/solana/strategy-verifier.js';
import {prepareMultiply} from '../src/solana/strategy-multiply.js';
import {buildSolanaStrategyExecutePlan} from '../src/solana/yield-park.js';
import {isProtectedSolanaMint} from '../src/solana/spl-dust.js';

// [MOCK / SYNTHETIC] No remote writes, real keys, or live wallet balances.
const owner=Keypair.generate().publicKey,other=Keypair.generate().publicKey;
const holding=(asset:Holding['asset'],raw:string):Holding=>({
  asset,raw,symbol:ASSETS[asset].symbol,amountUi:'',address:positionAddress(owner,'kelly-alpha',new PublicKey(ASSETS[asset].mint)).toBase58(),
});
const target=(asset:Target['asset'],weightBps:number):Target=>({asset,weightBps,symbol:ASSETS[asset].symbol});
const kelly=[target('jlp',6000),target('kamino_prime_usdc',4000)];
const balances=[holding('jlp','8000000'),holding('jupiter_lend_usdc','2000000')];

test('SPL account amounts round-trip as unsigned 64-bit integers without truncation',()=>{
  const raw=Buffer.alloc(AccountLayout.span);
  const encoded=Buffer.alloc(AccountLayout.span);
  const limit=1n<<64n;
  for(const amount of [0n,0x0102030405060708n,limit-1n]) {
    raw.writeBigUInt64LE(amount,64); // Mint and owner are two 32-byte public keys.
    const account=AccountLayout.decode(raw);
    assert.equal(account.amount,amount);
    AccountLayout.encode(account,encoded);
    assert.deepEqual(encoded,raw);
  }
  const account=AccountLayout.decode(raw);
  for(const amount of [-1n,limit]) {
    assert.throws(()=>AccountLayout.encode({...account,amount},encoded),RangeError);
  }
});

test('Every supported position is distinct and within the deployed program namespaces',()=>{
  const seen=new Set<string>();
  for (const id of Object.keys(POSITIONS) as StrategyKey[]) {
    assert(POSITIONS[id]>=1 && POSITIONS[id]<=7);
    for(const asset of ALLOWED_LEGS[id]) {
      const mint=new PublicKey(ASSETS[asset].mint);
      assert(isProtectedSolanaMint(mint.toBase58()),asset+' must never enter dust cleanup');
      const pos=positionAddress(owner,id,mint);
      assert(!seen.has(pos.toBase58()),id+' and '+asset);
      seen.add(pos.toBase58());
      assert(!ata(mint,owner).equals(pos));
      assert(!positionAddress(other,id,mint).equals(pos));
      assert(!positionAddress(owner,id,mint,STRATEGY_PROGRAMS.devnet).equals(pos));
    }
  }
  assert(!multiplyAddress(owner).equals(multiplyAddress(other)));
  assert.throws(()=>strategyKey('__proto__'));
  assert.throws(()=>walletKey(SystemProgram.programId.toBase58()));
  assert.throws(()=>walletKey(multiplyAddress(owner).toBase58()));
});

test('Deposits account for every unit and require the advertised legs and weights',()=>{
  assert.deepEqual(splitAmount(1123456n,[6000,4000]),[674073n,449383n]);
  assert.deepEqual(splitAmount(1123456000n,[4500,3500,2000]),[505555200n,393209600n,224691200n]);
  assert.deepEqual(depositSteps(100n,kelly,balances).map(x=>[x.amountRaw,x.expectedPosition]),[['60','8000000'],['40','0']]);
  assert(validAllocation('kelly-alpha',kelly));
  assert(validAllocation('vol-harvest',[target('jlp',8500),target('jupiter_lend_usdc',1500)]));
  assert(validAllocation('sol-lst',[target('msol',4500),target('hylosol',3500),target('jupsol',2000)]));
  assert(!validAllocation('vol-harvest',kelly));
  assert(!validAllocation('kelly-alpha',[target('jlp',10000)]));
  assert(!validAllocation('sol-lst',[target('msol',4500),target('msol',3500),target('inf',2000)]));
  assert(!validAllocation('usdc-core',[target('kamino_usdc',6000),target('jupiter_lend_usdc',4000)]));
  assert.throws(()=>splitAmount(1n,[6000,4000]));
  assert.throws(()=>splitAmount(20n,[6000,3000]));
  assert.equal(amountRaw('0.000000001',9),1n);
  for (const bad of ['1.0000001','1e5','-1','0','2.3.4',1]) assert.throws(()=>amountRaw(bad,6));
});

test('Withdrawals respect the selected percentage and cannot change the strategy or exceed the balance',()=>{
  assert.deepEqual(redemptionSteps('recover',balances,2500).map(x=>x.amountRaw),['2000000','500000']);
  assert.throws(()=>redemptionSteps('withdraw',balances,10001));
  const leg=redemptionSteps('withdraw',balances,10000)[0];
  assert.throws(()=>parseStep('usdc-core',leg));
  assert.throws(()=>parseStep('vol-harvest',{...leg,amountRaw:'8000001'}));
  assert.throws(()=>parseStep('kelly-alpha',{...leg,expectedPosition:'18446744073709551616'}));
  assert.throws(()=>parseStep('kelly-alpha',{...leg,action:'open-loop'}));
  assert.throws(()=>parseStep('kelly-alpha',{...leg,action:'deposit',amountRaw:'100000000000001'}));
});

test('Rebalance sells obsolete holdings first and spends at most 99% of projected sales',()=>{
  const steps=rebalanceSteps(balances,[8000000n,2000000n],kelly,600);
  assert.deepEqual(steps.map(x=>[x.action,x.asset,x.amountRaw]),[
    ['withdraw','jlp','2000000'],['withdraw','jupiter_lend_usdc','2000000'],['deposit','kamino_prime_usdc','3960000'],
  ]);
  const same=[target('jlp',6000),target('jupiter_lend_usdc',4000)];
  assert.deepEqual(rebalanceSteps(balances,[63n,37n],same,600),[]);
  assert.throws(()=>rebalanceSteps(balances,[63n,0n],same,600));
});

test('Kelly tracks observed peaks, thresholds, balance changes and drawdown brakes',()=>{
  const start=kellyCheckpoint(10000n,balances,null);
  assert.equal(start.continuous,false);
  assert.equal(kellyCheckpoint(10150n,balances,start).locked,'0');
  const up=kellyCheckpoint(12000n,balances,start);
  assert.equal(up.locked,'400');
  assert.equal(kellyCheckpoint(12000n,balances,up).locked,'400');
  const drawdown=kellyCheckpoint(9000n,balances,up);
  assert.equal(drawdown.peak,'12000');
  assert.equal(kellyCheckpoint(11000n,balances.slice(1),up).locked,'0');
  assert.equal(kellyCheckpoint(1000n,balances,up).locked,'350');
  assert(computeKellyTarget(30,5,9000n,12000n,400n)<computeKellyTarget(30,5,12000n,12000n,400n));
});

test('Guarded borrowing ignores stale or synthetic rate history and requires explicit consent',async()=>{
  const day=86400000,now=Date.UTC(2026,11,31);
  const week=Array.from({length:7},(_,i)=>({day:new Date(now-(6-i)*day).toISOString().slice(0,10),
    jupsol:6,kaminoBorrow:5,kaminoBorrowSource:'kamino_reserve'} as HistoricalDayRates));
  assert.equal(guardedSignal(week,now)?.entry,true);
  assert.equal(guardedSignal(week,now+3*day),null);
  assert.equal(guardedSignal(week.slice(1),now),null);
  assert.equal(guardedSignal(week.map(d=>({...d,kaminoBorrow:5.7})),now)?.entry,false);
  assert.equal(guardedSignal(week.map(d=>({...d,kaminoBorrow:6})),now)?.exit,true);
  await assert.rejects(prepareMultiply({ownerAddress:owner.toBase58(),action:'open-loop'}),/liquidation risk/);
});

function example(action:'deposit'|'withdraw'|'recover'='deposit') {
  const id='kamino_usdc',amount=1000000n,deposit=action==='deposit',recover=action==='recover';
  const before=deposit?0n:amount;
  const expected=deposit?820000n:recover?amount:1210000n;
  const minimum=recover?amount:expected*9950n/10000n;
  const step=parseStep(id,{action,asset:id,amountRaw:String(amount),expectedPosition:String(before)});
  const trade=recover?null:{...reserveInstructions(owner,amount,!deposit),minimum,expected,lookupTables:[],venue:'Kamino'};
  const {ixs,position}=settlementInstructions({id,owner,step,trade,positionBefore:before,sourceBefore:amount,legBefore:0n,slot:100});
  const blockhash=Keypair.generate().publicKey.toBase58();
  const message=new TransactionMessage({payerKey:owner,recentBlockhash:blockhash,instructions:ixs}).compileToV0Message();
  const tx=new VersionedTransaction(message);
  const r:Awaited<ReturnType<typeof prepareLeg>>={
    step,cluster:'mainnet',strategyId:id,ownerAddress:owner.toBase58(),blockhash,position:position.toBase58(),protocolFeeBps:0,
    expectedRaw:String(expected),minimumRaw:String(minimum),sourceBefore:String(amount),legBefore:'0',positionBefore:String(before),
    feeLamports:recover?5800:10000,rentLamports:0,expiresSlot:250,expiresAt:Date.now()+40000,simulatedSlot:101,
    inputSymbol:deposit?'USDC':ASSETS[id].symbol,outputSymbol:deposit||recover?ASSETS[id].symbol:'USDC',
    inputUi:'1',minimumUi:deposit?'0.8159':recover?'1':'1.20395',expectedUi:deposit?'0.82':recover?'1':'1.21',
    venue:'Kamino',transactionBase64:Buffer.from(tx.serialize()).toString('base64'),messageId:messageId(message.serialize()),
    lastValidBlockHeight:225,unitsConsumed:90000,
  };
  return {tx,r,step,ixs};
}
test('Wallet verifier accepts pinned reserve deposit, redemption and in-kind token recovery',()=>{
  for(const kind of ['deposit','withdraw','recover'] as const) {
    const {tx,r,step}=example(kind);
    assert(tx.serialize().length<=1232);
    const restored=VersionedTransaction.deserialize(tx.serialize());
    verifyStrategyTransaction(restored,owner.toBase58(),r,step);
    if(kind==='recover')assert(!tx.message.staticAccountKeys.some(k=>k.toBase58()===VENUE.klend));
  }
});

test('Wallet review binds recovery to the exact serialized message and a valid search interval',()=>{
  const {tx,r,step}=example('recover');
  for(const invalid of [{messageId:'0'.repeat(64)},{lastValidBlockHeight:0},{simulatedSlot:0,expiresSlot:150}]) {
    assert.throws(()=>verifyStrategyTransaction(tx,owner.toBase58(),{...r,...invalid},step),/transaction receipt/);
  }
  tx.message.recentBlockhash=Keypair.generate().publicKey.toBase58();
  assert.throws(()=>verifyStrategyTransaction(tx,owner.toBase58(),
    {...r,blockhash:tx.message.recentBlockhash},step),/transaction receipt/);
});

test('Wallet verifier rejects different mints, amounts, signers, network, fees and extra instructions',()=>{
  const {tx,r,step}=example();
  for(const change of [{ownerAddress:other.toBase58()},{cluster:'devnet' as const},{expiresAt:0},{feeLamports:50000},
      {strategyId:'kamino_prime_usdc' as const},{minimumRaw:'1'},{positionBefore:'1'},{outputSymbol:'USDC'}]) {
    assert.throws(()=>verifyStrategyTransaction(tx,owner.toBase58(),{...r,...change},step),/Pre-sign/);
  }
  const clean=()=>VersionedTransaction.deserialize(tx.serialize());
  for(const edit of [
    (t:VersionedTransaction)=>{t.signatures[0][0]=1;},
    (t:VersionedTransaction)=>{t.message.staticAccountKeys[0]=other;},
    (t:VersionedTransaction)=>{t.message.compiledInstructions.push(t.message.compiledInstructions[0]);},
    (t:VersionedTransaction)=>{t.message.compiledInstructions[5].data[18]^=1;},
    (t:VersionedTransaction)=>{t.message.compiledInstructions[6].data[8]^=1;},
    (t:VersionedTransaction)=>{t.message.compiledInstructions[6].accountKeyIndexes[8]=0;},
  ]) {
    const t=clean();
    edit(t);
    assert.throws(()=>verifyStrategyTransaction(t,owner.toBase58(),r,step),/Pre-sign/);
  }
});

test('Unverified programs, a cluster mismatch and simulation errors all stop a build',async()=>{
  const {step,ixs,r}=example();
  const blank={getGenesisHash:async()=>STRATEGY_PROGRAMS.mainnet.genesis,
    getMultipleAccountsInfoAndContext:async()=>({context:{slot:123},value:[null,null,null,null]})} as unknown as Connection;
  assert.equal((await checkStrategyPrograms(blank,'mainnet')).active,false);
  await assert.rejects(checkStrategyPrograms(blank,'devnet'),/network/);
  await assert.rejects(prepareLeg(blank,owner,'kamino_usdc',step),/signing is paused/);
  const rpc={getLatestBlockhash:async()=>({blockhash:r.blockhash}),getFeeForMessage:async()=>({value:10000}),
    simulateTransaction:async()=>({value:{err:{InstructionError:[4,'Custom']}}})} as unknown as Connection;
  await assert.rejects(simulateReview({rpc,owner,instructions:ixs,tables:[],watch:[],minContextSlot:1,minimumRemaining:0n}),/simulation failed/);
  await assert.rejects(buildSolanaStrategyExecutePlan({ownerAddress:owner.toBase58(),amountUi:1,strategyId:'kamino_usdc',
    buildTransaction:true,slippageBps:200,fetchLiveApy:false}),/fixed limits/);
});

test('Interrupted submissions match the signed message and never infer failure from an incomplete search',async()=>{
  const {tx,r}=example(),signature='2'.repeat(88);
  const request={signature:null,slot:101,hash:r.messageId,blockhash:r.blockhash,lastValidBlockHeight:225};
  const item={signature,slot:108};
  const record={transaction:{message:tx.message,signatures:[signature]},slot:108,meta:{fee:10000,err:null}};
  const mock=(extra:Record<string,unknown>)=>({getBlockHeight:async()=>226,isBlockhashValid:async()=>({value:false}),
    getSignatureStatus:async()=>({value:null}),getFirstAvailableBlock:async()=>1,
    getSignaturesForAddress:async()=>[item],getTransaction:async()=>record,...extra} as unknown as Connection);
  const status=(extra:Record<string,unknown>)=>findReceipt(mock(extra),owner,request).then(r=>r.state);
  assert.equal(await status({}),'confirmed');
  assert.equal(await status({getTransaction:async()=>({...record,meta:{...record.meta,err:'failed'}})}),'failed');
  assert.equal(await status({getTransaction:async()=>null}),'pending');
  assert.equal(await status({getBlockHeight:async()=>225,getSignaturesForAddress:async()=>[]}), 'pending');
  assert.equal(await status({getFirstAvailableBlock:async()=>150,getSignaturesForAddress:async()=>[]}), 'pending');
  assert.equal(await status({getSignaturesForAddress:async()=>[]}), 'expired');
  await assert.rejects(findReceipt(mock({}),owner,{...request,signature,hash:'0'.repeat(64)}),/differs/);
});
