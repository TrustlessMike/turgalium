// [MOCK / SYNTHETIC] Offline LiteSVM output. No signing or submission.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {PublicKey, VersionedTransaction, type Connection} from '@solana/web3.js';
import {getAssociatedTokenAddressSync as ata} from '@solana/spl-token';
import {JUPSOL_MINT, WSOL_MINT} from '../src/solana/kamino-market.js';
import {multiplyAddress} from '../src/solana/strategy-guarded.js';
import {prepareLoanOnMainnet, type prepareMultiply} from '../src/solana/strategy-multiply.js';
import {positionAddress, STRATEGY_PROGRAMS} from '../src/solana/strategy-programs.js';
import {verifyMultiplyTransaction} from '../src/solana/strategy-verifier.js';

const fixture:Awaited<ReturnType<typeof prepareMultiply>>=JSON.parse(
  readFileSync(new URL('./fixtures/guarded-wallet-exit.json',import.meta.url),'utf8'));
const owner=new PublicKey(fixture.ownerAddress);
const obligation=multiplyAddress(owner);
const mint=new PublicKey(JUPSOL_MINT);
const position=positionAddress(owner,'guarded-jupsol',mint);
const intent={action:'close-wallet',expectedObligation:obligation.toBase58()};
const programs=STRATEGY_PROGRAMS.mainnet;

test('Only direct repayment checks the outside loan without reading strategy programs or position',async()=>{
  const reads:string[][]=[];
  const rpc={
    getGenesisHash:async()=>programs.genesis,
    getMultipleAccountsInfoAndContext:async(keys:PublicKey[])=>{
      reads.push(keys.map(String));
      return {context:{slot:123},value:keys.map(()=>null)};
    },
  } as unknown as Connection;
  for(const args of [{},{...intent,expectedObligation:owner.toBase58()},{...intent,expectedPosition:'0'},
    {...intent,acceptLiquidationRisk:true}]) {
    await assert.rejects(prepareLoanOnMainnet(rpc,owner,'close-wallet',args),/Kamino loan/);
  }
  assert.equal(reads.length,0);
  await assert.rejects(prepareLoanOnMainnet(rpc,owner,'close-wallet',intent),/position changed/);
  assert.deepEqual(reads,[[obligation,ata(mint,owner),ata(new PublicKey(WSOL_MINT),owner),owner].map(String)]);
  for(const action of ['open-loop','close-loop'] as const){
    await assert.rejects(prepareLoanOnMainnet(rpc,owner,action,{expectedPosition:'0'}),/programs are unverified/);
    assert.deepEqual(reads.at(-1)?.slice(0,2),[programs.guard,programs.vault].map(String));
  }
});

test('Wallet-only review binds a full repayment to the selected loan and wallet return',()=>{
  const tx=VersionedTransaction.deserialize(Buffer.from(fixture.transactionBase64,'base64'));
  const r={...fixture,expiresAt:Date.now()+30000};
  assert.equal(r.obligation,intent.expectedObligation);
  for (const key of [programs.guard,programs.vault,position])
    assert.equal(tx.message.staticAccountKeys.some(a=>a.equals(key)),false);
  verifyMultiplyTransaction(tx,r.ownerAddress,r,intent);
  for(const other of [fixture,{...r,obligation:r.ownerAddress},{...r,position:String(position)},
    {...r,positionBefore:'0'},{...r,minimumUi:'1'},{...r,minimumRaw:'1'},{...r,debtSol:'0.000000000'},
    {...r,protocolFeeBps:1},{...r,ownerAddress:position.toBase58()}]){
    assert.throws(()=>verifyMultiplyTransaction(tx,r.ownerAddress,other,intent),/Pre-sign/);
  }
  for(const wrong of [{action:'close-loop'},{action:'open-loop'},{action:'close-wallet'},
    {...intent,expectedObligation:r.ownerAddress},{...intent,expectedPosition:'0'},
    {...intent,acceptLiquidationRisk:true}]){
    assert.throws(()=>verifyMultiplyTransaction(tx,r.ownerAddress,r,wrong),/Pre-sign/);
  }
});
