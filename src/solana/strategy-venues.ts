import { PublicKey, TransactionInstruction, type AccountMeta } from '@solana/web3.js';
import { getAssociatedTokenAddressSync as ata, TOKEN_PROGRAM_ID } from '@solana/spl-token';
import {
  ASSETS, uiAmount, KAMINO_PRIME, VENUE, SLIPPAGE_BPS, type AssetKey,
  SOLANA_USDC_MINT, SOLANA_JUPITER_LEND_JLUSDC_MINT,
} from './strategy-policy.js';
export { ASSETS, uiAmount, KAMINO_PRIME, KAMINO_SHARES, VENUE, SLIPPAGE_BPS, LST_KEYS,
  type AssetKey, type LegKey } from './strategy-policy.js';

export function atoms(ui: string, decimals: number) {
  if (typeof ui !== 'string' || !/^(0|[1-9]\d{0,12})(\.\d+)?$/.test(ui)) throw new Error('Enter a positive decimal amount.');
  const [whole, part=''] = ui.split('.');
  if (part.length > decimals) throw new Error(`Use at most ${decimals} decimal places.`);
  const amount = BigInt(whole + part.padEnd(decimals,'0'));
  if (amount <= 0n || amount > 0xffff_ffff_ffff_ffffn) throw new Error('Amount out of range.');
  return amount;
}
function jupiterConfig() {
  const key = process.env.JUPITER_API_KEY?.trim();
  return {url:key?'https://api.jup.ag':'https://lite-api.jup.ag', headers:key ? {'x-api-key':key} : {} as Record<string,string>};
}

// Only public quote and instruction endpoints. The server never signs or broadcasts.
async function venueApi(provider:'Jupiter'|'Kamino', path:string, body?:object) {
  const config = provider==='Jupiter' ? jupiterConfig() : {url:'https://api.kamino.finance',headers:{}};
  for (let attempt=0; attempt<2; attempt++) {
    const r = await fetch(config.url+path, {
      signal:AbortSignal.timeout(7000), redirect:'error',
      headers:{Accept:'application/json','Content-Type':'application/json',...config.headers},
      method:body?'POST':'GET', body:body?JSON.stringify(body):undefined,
    });
    if (r.status===429 && !attempt) {
      const delay = Number(r.headers.get('retry-after') || 1);
      if (!Number.isFinite(delay) || delay>3) throw new Error(provider+' is busy. Refresh the quote shortly.');
      await new Promise(resolve=>setTimeout(resolve,Math.max(delay*1000,1000)));
      continue;
    }
    if (!r.ok) throw new Error(provider+' could not prepare this route (HTTP '+r.status+'). Refresh the quote.');
    const result = await r.json();
    if (!result || typeof result!=='object' || result.error) throw new Error('Invalid response from '+provider+'.');
    return result;
  }
  throw new Error(provider+' rate limit. Refresh the quote shortly.');
}

interface WireInstruction {
  programId?:string;programAddress?:string;data:string;
  accounts:{pubkey?:string;address?:string;isSigner?:boolean;isWritable?:boolean;role?:string}[];
}
function decodeInstruction(ix:WireInstruction, program:string, owner:PublicKey) {
  if (!ix || (ix.programId??ix.programAddress)!==program || !Array.isArray(ix.accounts) ||
      !ix.accounts.length || ix.accounts.length>80 || typeof ix.data!=='string' || ix.data.length>1800) {
    throw new Error('Unexpected venue program or accounts.');
  }
  const keys:AccountMeta[]=ix.accounts.map(a=>{
    const pubkey=new PublicKey(a.pubkey??a.address??'');
    const isSigner=a.isSigner===true || !!a.role?.endsWith('_SIGNER');
    const isWritable=a.isWritable===true || !!a.role?.startsWith('WRITABLE');
    if (isSigner && !pubkey.equals(owner)) throw new Error('Unexpected venue authority.');
    return {pubkey,isSigner,isWritable};
  });
  // A Jupiter route can repeat the owner as an account for each hop.
  if (!keys[program===VENUE.jupiter?1:0]?.isSigner) throw new Error('Expected the connected wallet to sign.');
  return new TransactionInstruction({programId:new PublicKey(program),keys,data:Buffer.from(ix.data,'base64')});
}
function matchAccounts(ix:TransactionInstruction, slots:Record<number,string|PublicKey>) {
  for(const [i,k] of Object.entries(slots)) {
    if (ix.keys[Number(i)]?.pubkey.toBase58()!==String(k)) throw new Error('Venue account does not match the reviewed route.');
  }
}
export interface Trade {
  refresh?:TransactionInstruction;
  instruction:TransactionInstruction;
  lookupTables:string[];
  expected:bigint;
  minimum:bigint;
  venue:string;
}

export async function quoteSwap(input:AssetKey,output:AssetKey,amount:bigint, maxAccounts=24) {
  const params = new URLSearchParams({inputMint:ASSETS[input].mint,outputMint:ASSETS[output].mint,
    amount:amount.toString(),slippageBps:String(SLIPPAGE_BPS),swapMode:'ExactIn',
    restrictIntermediateTokens:'true',maxAccounts:String(maxAccounts)});
  // The narrow hyloSOL exit consistently selected a failing Sanctum Infinity
  // calculator. Leave room for Jupiter's liquid unstake route at the same cap.
  if (input==='hylosol' && output==='SOL') {
    params.set('maxAccounts','32');
    params.set('excludeDexes','Sanctum Infinity');
  }
  const q = await venueApi('Jupiter','/swap/v1/quote?'+params);
  if (q.inputMint!==ASSETS[input].mint || q.outputMint!==ASSETS[output].mint ||
      q.inAmount!==String(amount) || q.swapMode!=='ExactIn' || q.slippageBps!==SLIPPAGE_BPS ||
      q.platformFee || !/^\d+$/.test(q.outAmount) || !/^\d+$/.test(q.otherAmountThreshold) ||
      !Number.isFinite(Number(q.priceImpactPct)) || Math.abs(Number(q.priceImpactPct))>0.05) {
    throw new Error('Jupiter quote failed amount, mint, fee or price impact checks.');
  }
  const expected=BigInt(q.outAmount), minimum=BigInt(q.otherAmountThreshold);
  if (minimum<=0n || minimum>expected || minimum < expected*BigInt(10000-SLIPPAGE_BPS)/10000n) {
    throw new Error('Jupiter minimum output is outside the reviewed slippage limit.');
  }
  return {q,expected,minimum};
}

export async function buildSwap(owner:PublicKey,input:AssetKey,output:AssetKey,amount:bigint, maxAccounts=24):Promise<Trade> {
  const {q,expected,minimum}=await quoteSwap(input,output,amount,maxAccounts);
  const packet=await venueApi('Jupiter','/swap/v1/swap-instructions',{
    userPublicKey:owner.toBase58(),quoteResponse:q,wrapAndUnwrapSol:false,
    asLegacyTransaction:false,dynamicComputeUnitLimit:false,useSharedAccounts:false,
  });
  // Derive all setup, cleanup, compute budget and ATA instructions ourselves.
  if (packet.tokenLedgerInstruction || packet.cleanupInstruction || packet.otherInstructions?.length) {
    throw new Error('This route needs additional instructions. Refresh the quote.');
  }
  const instruction=decodeInstruction(packet.swapInstruction,VENUE.jupiter,owner);
  const data=instruction.data;
  if (data.length<31 || data.subarray(0,8).toString('hex')!=='e517cb977ae3ad2a' ||
      data.readBigUInt64LE(data.length-19)!==amount || data.readBigUInt64LE(data.length-11)!==expected ||
      data.readUInt16LE(data.length-3)!==SLIPPAGE_BPS || data.at(-1)!==0) {
    throw new Error('Jupiter instruction differs from its quote.');
  }
  matchAccounts(instruction,{0:TOKEN_PROGRAM_ID,1:owner,2:ata(new PublicKey(ASSETS[input].mint),owner),
    3:ata(new PublicKey(ASSETS[output].mint),owner),4:VENUE.jupiter,5:ASSETS[output].mint,6:VENUE.jupiter,8:VENUE.jupiter});
  return {instruction,expected,minimum,venue:'Jupiter Swap',lookupTables:packet.addressLookupTableAddresses??[]};
}

export type EarnKey='jupiter_lend_usdc'|'kamino_prime_usdc';
export async function earnValue(asset:EarnKey,amount:bigint,redeem:boolean):Promise<bigint> {
  if (asset==='jupiter_lend_usdc') {
    const tokens=await venueApi('Jupiter','/lend/v1/earn/tokens');
    const item=tokens.find((s:{assetAddress:string;address:string})=>s.assetAddress===SOLANA_USDC_MINT && s.address===SOLANA_JUPITER_LEND_JLUSDC_MINT);
    const rate=String(redeem?item?.convertToAssets:item?.convertToShares);
    if (!/^\d{5,8}$/.test(rate)) throw new Error('Jupiter Earn conversion rate unavailable.');
    return amount*BigInt(rate)/1000000n;
  }
  const metrics=await venueApi('Kamino','/kvaults/vaults/'+KAMINO_PRIME+'/metrics');
  const rate=String(metrics.tokensPerShare);
  if (!/^\d{1,2}(\.\d{1,36})?$/.test(rate)) throw new Error('Kamino Prime conversion rate unavailable.');
  const [integer,fraction='']=rate.split('.');
  const unit=10n**BigInt(fraction.length),price=BigInt(integer+fraction);
  if (!price) throw new Error('Invalid Kamino share price.');
  return redeem?amount*price/unit:amount*unit/price;
}
export function earnInstruction(owner:PublicKey,asset:EarnKey,amount:bigint,redeem:boolean,raw:WireInstruction) {
  const ix=decodeInstruction(raw,VENUE[asset],owner);
  const usdc=ata(new PublicKey(SOLANA_USDC_MINT),owner);
  const mint=ASSETS[asset].mint;
  const shares=ata(new PublicKey(mint),owner);
  const discriminator=redeem?(asset==='kamino_prime_usdc'?'1383709baadc2239':'b80c569546c461e1'):'f223c68952e1f2b6';
  if (amount<=0n || ix.data.length!==16 || ix.data.subarray(0,8).toString('hex')!==discriminator) {
    throw new Error('Unsupported lending operation.');
  }
  if (asset==='kamino_prime_usdc') {
    matchAccounts(ix,redeem?
      {0:owner,1:KAMINO_PRIME,5:usdc,6:SOLANA_USDC_MINT,7:shares,8:mint,9:TOKEN_PROGRAM_ID,10:TOKEN_PROGRAM_ID,11:VENUE.klend,13:VENUE.kamino_prime_usdc}:
      {0:owner,1:KAMINO_PRIME,3:SOLANA_USDC_MINT,5:mint,6:usdc,7:shares,8:VENUE.klend,9:TOKEN_PROGRAM_ID,10:TOKEN_PROGRAM_ID,12:VENUE.kamino_prime_usdc});
    // The withdraw-from-available endpoint can request u64::MAX (all shares).
    // Burn only the exact reviewed shares. Never auto-stake via Kamino Farms.
    if (redeem) ix.data.writeBigUInt64LE(amount,8);
  } else {
    matchAccounts(ix,redeem?
      {0:owner,1:shares,2:usdc,5:SOLANA_USDC_MINT,6:mint,13:'jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC',15:TOKEN_PROGRAM_ID}:
      {0:owner,1:usdc,2:shares,3:SOLANA_USDC_MINT,6:mint,12:'jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC',14:TOKEN_PROGRAM_ID});
  }
  if (ix.data.readBigUInt64LE(8)!==amount) throw new Error('Lending amount differs from the reviewed amount.');
  return ix;
}

export async function buildEarn(owner:PublicKey,asset:EarnKey,amount:bigint,redeem:boolean):Promise<Trade> {
  const signer=owner.toBase58();
  const action=redeem?'redeem':'deposit';
  const [expected,packet]=await Promise.all([earnValue(asset,amount,redeem),asset==='jupiter_lend_usdc'?
    venueApi('Jupiter','/lend/v1/earn/'+action+'-instructions',{signer,asset:SOLANA_USDC_MINT,
      [redeem?'shares':'amount']:String(amount)}):
    venueApi('Kamino','/ktx/kvault/'+(redeem?'withdraw':'deposit')+'-instructions',{
      wallet:signer,kvault:KAMINO_PRIME,amount:uiAmount(amount,6)})]);
  if (!Array.isArray(packet.instructions)) throw new Error('Missing lending instructions.');
  const selected=packet.instructions.filter((ix:WireInstruction)=>(ix.programAddress??ix.programId)===VENUE[asset]);
  if (selected.length!==1) throw new Error('This amount requires a different liquidity route. Withdraw receipt tokens instead.');
  const instruction=earnInstruction(owner,asset,amount,redeem,selected[0]);
  const minimum=expected*9950n/10000n;
  if (minimum<=0n) throw new Error('The amount is too small for this vault.');
  return {instruction,expected,minimum,venue:asset==='kamino_prime_usdc'?'Kamino USDC Prime':'Jupiter Earn',
    lookupTables:asset==='kamino_prime_usdc'?Object.keys(packet.lutsByAddress??{}):[]};
}
