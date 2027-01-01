// Standalone integration test. The only possible RPC endpoint is this machine.
// [MOCK / SYNTHETIC] Mints and venue fills are test fixtures. Programs run as SBF.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  Connection, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction,
  type TransactionInstruction,
} from '@solana/web3.js';
import {
  createMint, createAccount, mintTo, getAccount, createTransferCheckedInstruction,
  getOrCreateAssociatedTokenAccount, createApproveInstruction, createRevokeInstruction,
} from '@solana/spl-token';
import {
  STRATEGY_PROGRAMS, PROGRAM_HASHES, positionAddress, positionInstruction, guardInstruction,
} from '../src/solana/strategy-programs.js';

const c = new Connection('http://127.0.0.1:18981','confirmed');
const programs = STRATEGY_PROGRAMS.devnet;
assert(!Object.values(STRATEGY_PROGRAMS).map(x=>String(x.genesis)).includes(await c.getGenesisHash()));
for (const name of ['vault','guard'] as const) {
  const program = await c.getAccountInfo(programs[name]);
  assert(program?.executable);
  const {PublicKey} = await import('@solana/web3.js');
  const bytes = (await c.getAccountInfo(new PublicKey(program.data.subarray(4))))?.data.subarray(45);
  assert(bytes && createHash('sha256').update(bytes).digest('hex') === PROGRAM_HASHES[name]);
}
console.log('[MOCK / SYNTHETIC] Local validator, isolated keypairs and token mints. Both deployed binary hashes match.');
const user = Keypair.generate(), other = Keypair.generate();
const owner = user.publicKey;
const airdrop = await c.requestAirdrop(owner,2_000_000_000);
assert.equal((await c.confirmTransaction(airdrop,'confirmed')).value.err, null);
const mint = await createMint(c,user,owner,null,6);
const receipt = await createMint(c,user,owner,null,6);
const liquid = (await getOrCreateAssociatedTokenAccount(c,user,mint,owner)).address;
const output = (await getOrCreateAssociatedTokenAccount(c,user,receipt,owner)).address;
const seller = await createAccount(c,user,mint,other.publicKey);
const market = await createAccount(c,user,receipt,other.publicKey);
await mintTo(c,user,mint,liquid,user,1000n);
await mintTo(c,user,receipt,market,user,1000n);
const tx = async (ix:TransactionInstruction[], signers=[user]) =>
  sendAndConfirmTransaction(c,new Transaction().add(...ix),signers,{commitment:'confirmed',preflightCommitment:'confirmed'});
const failure = async (label:string, ix: TransactionInstruction[], signers=[user]) => {
  const {blockhash,lastValidBlockHeight} = await c.getLatestBlockhash();
  const t = new Transaction({blockhash,lastValidBlockHeight,feePayer:owner}).add(...ix);
  t.sign(...signers);
  const signature = await c.sendRawTransaction(t.serialize(),{skipPreflight:true});
  const result = await c.confirmTransaction({signature,blockhash,lastValidBlockHeight},'confirmed');
  assert(result.value.err && 'InstructionError' in Object(result.value.err), label);
  console.log('rejected',label,JSON.stringify(result.value.err));
};
const balance = async (key=liquid) => (await getAccount(c,key,'confirmed')).amount;
const pocket = positionAddress(owner,'kelly-alpha',mint,programs);
const vol = positionAddress(owner,'vol-harvest',mint,programs);
const deposit = (amount:bigint) => positionInstruction({owner,strategy:'kelly-alpha',mint,liquid,action:'deposit',amount},programs);
const withdraw = (amount:bigint) => positionInstruction({owner,strategy:'kelly-alpha',mint,liquid,action:'withdraw',amount},programs);
await tx([SystemProgram.transfer({fromPubkey:owner,toPubkey:pocket,lamports:await c.getMinimumBalanceForRentExemption(0)}),deposit(100n)]);
assert.equal(await balance(),900n);
assert.equal(await balance(pocket),100n);
assert((await getAccount(c,pocket)).owner.equals(owner));
await tx([deposit(150n),positionInstruction({owner,strategy:'vol-harvest',mint,liquid,action:'deposit',amount:50n},programs)]);
assert.equal(await balance(vol),50n);
assert.equal(await balance(pocket),250n);
await tx([withdraw(25n)]);
assert.equal(await balance(pocket),225n);
console.log('deposit, segregated vaults, prefunded PDA, partial withdrawal passed');
await failure('overdraw',[withdraw(226n)]);
const wrong = withdraw(10n);
wrong.keys[2].pubkey = vol;
await failure('wrong strategy',[wrong]);
const wrongMint = withdraw(10n);
wrongMint.keys[3].pubkey = receipt;
await failure('wrong mint',[wrongMint]);
const wrongSigner = withdraw(10n);
wrongSigner.keys[0].pubkey = other.publicKey;
await failure('foreign wallet',[wrongSigner],[user,other]);
const unsigned = withdraw(10n);
unsigned.keys[0].isSigner=false;
unsigned.keys[0].pubkey=other.publicKey;
await failure('missing signature',[unsigned]);
const invalid = withdraw(10n);
invalid.data = invalid.data.subarray(1);
await failure('malformed instruction',[invalid]);
assert.equal(await balance(pocket),225n);
await tx([withdraw(225n)]);
assert.equal(await c.getAccountInfo(pocket),null);
assert.equal(await balance(),950n);
console.log('full withdrawal and rent recovery passed');
const intent = {owner,source:liquid,destination:output,expires:BigInt(await c.getSlot()+140),
  beforeIn:950n,beforeOut:0n,maxDebit:100n,minCredit:80n};
function fill(debit:bigint,credit:bigint,limits=intent) {
  return [guardInstruction({...limits,phase:'before'},programs),
    createTransferCheckedInstruction(liquid,mint,seller,owner,debit,6),
    createTransferCheckedInstruction(market,receipt,output,other.publicKey,credit,6),
    guardInstruction({...limits,phase:'after'},programs)];
}
await failure('return below minimum',fill(100n,79n),[user,other]);
await failure('excessive input',fill(101n,80n),[user,other]);
await failure('stale quote',fill(100n,80n,{...intent,expires:0n}),[user,other]);
await failure('balance changed',fill(100n,80n,{...intent,beforeIn:951n}),[user,other]);
assert.equal(await balance(),950n);
assert.equal(await balance(output),0n);
await tx([createApproveInstruction(output,other.publicKey,owner,5n)]);
await failure('delegated output',fill(100n,81n),[user,other]);
await tx([createRevokeInstruction(output,owner)]);
await mintTo(c,user,receipt,output,user,12n);
const realized = positionInstruction({owner,strategy:'sol-lst',mint:receipt,liquid:output,
  action:'deposit-output',amount:80n,baseline:12n},programs);
const gated = {...intent,expires:BigInt(await c.getSlot()+120),beforeOut:12n};
await tx([...fill(100n,83n,gated),realized],[user,other]);
assert.equal(await balance(output),12n);
assert.equal(await balance(),850n);
const locked = positionAddress(owner,'sol-lst',receipt,programs);
assert.equal(await balance(locked),83n);
await tx([createTransferCheckedInstruction(locked,receipt,output,owner,83n,6)]);
assert.equal(await balance(output),95n);
console.log('before/after guard, rollback, exact output segregation and owner-only direct SPL recovery passed');
