import { createHash } from 'node:crypto';
import {
  AddressLookupTableAccount, AddressLookupTableProgram, Connection, PublicKey,
  TransactionMessage, VersionedTransaction, type TransactionInstruction,
} from '@solana/web3.js';
import { checkStrategyPrograms, STRATEGY_PROGRAMS } from './strategy-programs.js';

export class ReviewError extends Error {}
export function requireReview(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new ReviewError(reason);
}
export function walletKey(address: unknown) {
  try {
    if (typeof address === 'string' && address.length >= 32 && address.length <= 44) {
      const key = new PublicKey(address);
      if (key.toBase58() === address && PublicKey.isOnCurve(key.toBytes()) && !key.equals(PublicKey.default)) return key;
    }
  } catch {}
  throw new ReviewError('Connect a valid Solana wallet.');
}

// Only retry read-only RPC calls. Never relay signed bytes or retry a wallet send.
export async function mainnetRead<T>(fn: (rpc: Connection) => Promise<T>): Promise<T> {
  const urls = new Set([process.env.SOLANA_RPC_URL?.trim(), 'https://api.mainnet-beta.solana.com',
    'https://solana-rpc.publicnode.com'].filter((s): s is string => !!s));
  for (const url of urls) {
    try {
      const rpc = new Connection(url, {
        commitment:'confirmed', disableRetryOnRateLimit:true,
        fetch: (url, init) => fetch(url, {...init, redirect:'error', signal:AbortSignal.timeout(7500)}),
      });
      requireReview(await rpc.getGenesisHash() === STRATEGY_PROGRAMS.mainnet.genesis, 'Unexpected Solana network.');
      return await fn(rpc);
    } catch (e) {
      if (e instanceof ReviewError) throw e;
      // Provider error messages can contain private endpoint URLs.
    }
  }
  throw new ReviewError('Solana mainnet is unavailable. Refresh to check again.');
}

export async function programStatus() {
  return mainnetRead(rpc => checkStrategyPrograms(rpc, 'mainnet'));
}

export function messageId(message: Uint8Array) {
  return createHash('sha256').update(message).digest('hex');
}

export async function lookupTables(rpc:Connection, ids: string[], pin: PublicKey[]) {
  const tables = [...new Set(ids)];
  requireReview(tables.length <= 12, 'Too many lookup tables.');
  if (!tables.length) return [];
  const keys = tables.map(id => new PublicKey(id));
  const accounts = await rpc.getMultipleAccountsInfo(keys, 'confirmed');
  const pinned = new Set(pin.map(p=>p.toBase58()));
  return accounts.map((info, i) => {
    requireReview(info && info.owner.equals(AddressLookupTableProgram.programId), 'Route lookup table is unavailable.');
    const state = AddressLookupTableAccount.deserialize(info.data);
    // Preserve the original indexes and keep all wallet, mint and payout keys
    // in the static key list where the browser can independently verify them.
    // The fee payer (pin[0]) is never looked up. The all-zero key would be
    // unsafe here because it is the real System Program used by ATA creation.
    state.addresses = state.addresses.map(key => pinned.has(key.toBase58()) ? pin[0] : key);
    const table = new AddressLookupTableAccount({key:keys[i], state});
    requireReview(table.isActive(), 'Route lookup table has expired.');
    return table;
  });
}

export async function simulateReview(args: {
  rpc:Connection; owner:PublicKey; instructions: TransactionInstruction[]; tables:AddressLookupTableAccount[];
  minContextSlot:number; minimumRemaining:bigint; watch:PublicKey[];
}) {
  const {rpc,owner,instructions,tables,minContextSlot,minimumRemaining,watch}=args;
  const block = await rpc.getLatestBlockhash({commitment:'confirmed',minContextSlot});
  const message = new TransactionMessage({payerKey:owner,recentBlockhash:block.blockhash,instructions})
    .compileToV0Message(tables);
  requireReview(message.header.numRequiredSignatures===1 && message.staticAccountKeys[0].equals(owner),
    'Only the connected wallet may sign this operation.');
  const tx = new VersionedTransaction(message);
  let bytes: Uint8Array;
  try {
    bytes = tx.serialize();
    if (bytes.length>1232) throw new Error();
  } catch {
    throw new ReviewError('This route exceeds the Solana transaction size limit. Refresh for a shorter route.');
  }
  const [simulation,fee] = await Promise.all([
    rpc.simulateTransaction(tx,{sigVerify:false, commitment:'confirmed',minContextSlot,
      accounts:{encoding:'base64',addresses:[owner,...watch].map(k=>k.toBase58())}}),
    rpc.getFeeForMessage(message,'confirmed'),
  ]);
  requireReview(fee.value !== null && fee.value<=25_000, 'Network fee changed. Refresh the quote.');
  const {err,accounts,unitsConsumed} = simulation.value;
  if (err) {
    const code = typeof err === 'object' && 'InstructionError' in err ? JSON.stringify(err.InstructionError).slice(0,90) : '';
    throw new ReviewError('Solana simulation failed'+(code?' at instruction '+code:'')+'. No signature requested. Refresh or withdraw the tokens directly.');
  }
  requireReview(accounts?.length === watch.length+1 && accounts[0] && BigInt(accounts[0].lamports) >= minimumRemaining,
    'Simulation did not preserve the wallet balance limit.');
  const result = {
    transactionBase64:Buffer.from(bytes).toString('base64'), messageId:messageId(message.serialize()),
    feeLamports:fee.value, unitsConsumed, simulatedSlot:simulation.context.slot, lastValidBlockHeight:block.lastValidBlockHeight,
    blockhash:block.blockhash, expiresAt:Date.now()+42_000,
  };
  return {result,accounts:accounts.slice(1),remaining:BigInt(accounts[0].lamports)};
}

export async function receipt(input:Record<string,unknown>) {
  const owner=walletKey(input.ownerAddress);
  const {signature,messageId:hash}=input;
  requireReview((signature===null || (typeof signature==='string' && /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(signature)))
    && typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash), 'Invalid transaction receipt.');
  const {simulatedSlot,lastValidBlockHeight,blockhash}=input;
  requireReview(Number.isSafeInteger(simulatedSlot) && Number(simulatedSlot)>0,'Missing simulation slot.');
  return mainnetRead(rpc=>findReceipt(rpc,owner,{
    signature,hash,slot:Number(simulatedSlot),lastValidBlockHeight,blockhash,
  }));
}

export async function findReceipt(rpc:Connection,owner:PublicKey,request:{
  signature:string|null;hash:string;slot:number;lastValidBlockHeight:unknown;blockhash:unknown;
}) {
  const {signature,hash,slot,blockhash,lastValidBlockHeight}=request;
  const pending={state:'pending' as const,signature};
  async function match(candidate:string) {
    const record=await rpc.getTransaction(candidate,{commitment:'confirmed',maxSupportedTransactionVersion:0});
    if (!record?.meta) return null;
    const message=record.transaction.message;
    if (record.transaction.signatures[0]!==candidate || !message.staticAccountKeys[0].equals(owner) ||
        messageId(message.serialize())!==hash) {
      requireReview(!signature && message.recentBlockhash!==blockhash,
        'Wallet receipt differs from this review. Check the transaction before continuing.');
      return false;
    }
    return {state:record.meta.err ? 'failed' as const : 'confirmed' as const,signature:candidate,
      slot:record.slot,feeLamports:record.meta.fee};
  }
  if (signature) {
    const found=await match(signature);
    if (found) return found;
  }
  // Once finalized height is past the last valid block, check complete history
  // for the review interval. A timeout, short provider retention or a missing
  // transaction body must never be treated as a failed send.
  const validHeight=Number.isSafeInteger(lastValidBlockHeight) && Number(lastValidBlockHeight)>0;
  const validHash=typeof blockhash==='string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(blockhash);
  const expired=validHeight && validHash && await rpc.getBlockHeight('finalized')>Number(lastValidBlockHeight) &&
    !(await rpc.isBlockhashValid(blockhash,{commitment:'finalized',minContextSlot:slot})).value;
  if (!expired && signature) return pending;
  if (expired && signature && (await rpc.getSignatureStatus(signature,{searchTransactionHistory:true})).value) return pending;
  const history=await rpc.getSignaturesForAddress(owner,{limit:16,minContextSlot:slot},expired?'finalized':'confirmed');
  let complete=history.length<16 || history[history.length-1].slot<slot;
  for(const item of history) {
    if(item.slot<slot) break;
    const found=await match(item.signature);
    if(found) return found;
    if(found===null) complete=false;
  }
  if (expired && complete && await rpc.getFirstAvailableBlock()<=slot) return {state:'expired' as const,signature};
  return pending;
}
