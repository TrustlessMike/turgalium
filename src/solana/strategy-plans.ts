import { PublicKey, SystemProgram, type AccountInfo, type Connection } from '@solana/web3.js';
import { unpackAccount } from '@solana/spl-token';
import { fetchSolanaVaults, type SolanaVaultItem } from './vaults.js';
import {
  ALLOWED_LEGS, ASSETS, POSITIONS, settlementAsset, validAllocation, type LegKey, type StrategyKey,
} from './strategy-policy.js';
import { atoms, earnValue, quoteSwap, uiAmount } from './strategy-venues.js';
import { positionAddress } from './strategy-programs.js';
import { mainnetRead, programStatus, requireReview, ReviewError, walletKey } from './strategy-rpc.js';

export function strategyKey(id: unknown): StrategyKey {
  requireReview(typeof id==='string' && Object.hasOwn(POSITIONS,id), 'Unknown Solana strategy.');
  return id as StrategyKey;
}
export function amountRaw(v:unknown, decimals:number) {
  try {
    requireReview(typeof v==='string' && v.length<=32, 'Enter an amount.');
    return atoms(v,decimals);
  } catch(e) {
    throw new ReviewError(e instanceof Error ? e.message : 'Enter a valid amount.');
  }
}
export function quantity(account:AccountInfo<Buffer>|null, key:PublicKey, owner:PublicKey, mint:PublicKey) {
  if (!account || (account.owner.equals(SystemProgram.programId) && !account.data.length && !account.executable)) return 0n;
  try {
    const token = unpackAccount(key,account);
    if (token.owner.equals(owner) && token.mint.equals(mint) && !token.delegate && !token.closeAuthority &&
        !token.isFrozen && token.isInitialized) return token.amount;
  } catch {}
  throw new ReviewError('Check the mint, owner, freeze status and permissions on the wallet token account.');
}

export interface Holding { asset:LegKey; address:string; raw:string; amountUi:string; symbol:string }
export async function readPositions(rpc:Connection,owner:PublicKey,strategy:StrategyKey) {
  const assets = ALLOWED_LEGS[strategy];
  const accounts=assets.map(asset=>positionAddress(owner,strategy,new PublicKey(ASSETS[asset].mint)));
  const info = await rpc.getMultipleAccountsInfo(accounts,'confirmed');
  // Include earlier selections even after the ranked list of providers or LSTs changes.
  return assets.flatMap((asset,i):Holding[]=>{
    const {mint,symbol,decimals}=ASSETS[asset];
    const n=quantity(info[i],accounts[i],owner,new PublicKey(mint));
    return n ? [{asset,address:accounts[i].toBase58(),raw:String(n),amountUi:uiAmount(n,decimals),symbol}] : [];
  });
}

export interface Target { asset:LegKey; weightBps:number; symbol:string }
export function allocation(id:StrategyKey,vaults:SolanaVaultItem[]):Target[] {
  const vault=vaults.find(v=>v.strategyKey===id);
  const fixed = ALLOWED_LEGS[id].length===1 ? ALLOWED_LEGS[id][0] : null;
  if (fixed) return [{asset:fixed,weightBps:10000,symbol:ASSETS[fixed].symbol}];
  const legs=(vault?.allocations??[]).flatMap(({asset,weightPct})=>asset && ALLOWED_LEGS[id].includes(asset)
      ? [{asset,weightBps:Math.round(weightPct*100),symbol:ASSETS[asset].symbol}] : []);
  return validAllocation(id,legs) ? legs : [];
}

export async function marketData() {
  const {vaults} = await fetchSolanaVaults({timeoutMs:6500}).catch(()=>({vaults:[] as SolanaVaultItem[]}));
  return (Object.keys(POSITIONS) as StrategyKey[]).map(strategyId=>({
    strategyId, source:settlementAsset(strategyId), targets:allocation(strategyId,vaults),
    apyPct:vaults.find(v=>v.strategyKey===strategyId)?.apyPct ?? null,
  }));
}
export async function catalog() {
  const [programs,strategies]=await Promise.all([programStatus().catch(()=>null),marketData()]);
  return {protocolFeeBps:0,programs,strategies};
}

export interface StrategyStep {
  action:'deposit'|'withdraw'|'recover';
  asset:LegKey;
  amountRaw:string;
  expectedPosition:string;
}
export function splitAmount(total:bigint, weights:number[]) {
  requireReview(weights.length>0 && weights.every(w=>Number.isInteger(w) && w>0) &&
    weights.reduce((sum,w)=>sum+w,0)===10000, 'Strategy rates are unavailable. Refresh for the full allocation.');
  let left=total;
  return weights.map((w,i)=>{
    const n=i===weights.length-1 ? left : total*BigInt(w)/10000n;
    requireReview(n>0n, 'Use a larger amount so each allocation receives tokens.');
    left-=n;
    return n;
  });
}
export function depositSteps(total:bigint,targets:Target[],holdings:Holding[]):StrategyStep[] {
  const amounts=splitAmount(total,targets.map(t=>t.weightBps));
  return targets.map(({asset},i)=>({action:'deposit',asset,amountRaw:String(amounts[i]),
    expectedPosition:holdings.find(h=>h.asset===asset)?.raw ?? '0'}));
}
export function redemptionSteps(action:'withdraw'|'recover',holdings:Holding[],bps:number):StrategyStep[] {
  requireReview(Number.isInteger(bps) && bps>0 && bps<=10000,'Choose a withdrawal between 0.01% and 100%.');
  const steps=holdings.flatMap(h=>{
    const amount=BigInt(h.raw)*BigInt(bps)/10000n;
    return amount>0n ? [{action,asset:h.asset,amountRaw:String(amount),expectedPosition:h.raw}] : [];
  });
  requireReview(steps.length>0, 'No withdrawable strategy tokens for this amount.');
  return steps;
}

export function computeKellyTarget(jlpApy:number,stableApy:number,current:bigint,peak:bigint,locked:bigint) {
  requireReview(current>0n && peak>=current && locked>=0n && locked<=current, 'Review the Kelly balance history.');
  const drawdown=100*Number(peak-current)/Number(peak);
  // Use only observed drawdown and current yields. Never trade a simulated market path.
  const stress=drawdown>=6;
  const sigma=stress ? 0.36 : drawdown>=3 ? 0.24 : 0.22;
  const raw=0.45*Math.max(0,(jlpApy-stableApy)/100)/(sigma*sigma);
  const cap=stress ? 0.18 : 0.52;
  const brake=Math.max(0.10,Math.min(1,1-(drawdown-1.5)*0.15));
  const fraction=Math.max(0.08,Math.min(raw,cap)*brake);
  return Math.round(10000*fraction*Number(current-locked)/Number(current));
}

export function kellyCheckpoint(total:bigint,holdings:Holding[],previous:unknown) {
  const prev=previous as {peak?:string;locked?:string;balances?:string}|undefined;
  const balances=holdings.map(h=>h.asset+'='+h.raw).join(',');
  const continuous=prev?.balances===balances && typeof prev.peak==='string' && /^[1-9]\d{0,19}$/.test(prev.peak) &&
    typeof prev.locked==='string' && /^\d{1,20}$/.test(prev.locked);
  const prior=continuous ? BigInt(prev!.peak!) : total;
  const peak=prior>total ? prior : total;
  const gain=total*1000n>prior*1015n ? (total-prior)/5n : 0n;
  const saved=(continuous ? BigInt(prev!.locked!) : 0n)+gain;
  const cap=total*35n/100n;
  return {peak:String(peak),locked:String(saved>cap?cap:saved),balances,continuous};
}

async function redemptionEstimate(source:'USDC'|'SOL',asset:LegKey,amount:bigint) {
  if (asset==='jupiter_lend_usdc' || asset==='kamino_prime_usdc') return earnValue(asset,amount,true);
  return (await quoteSwap(asset,source,amount)).expected;
}
export function rebalanceSteps(holdings:Holding[],values:bigint[],targets:Target[],deadbandBps:number) {
  const total=values.reduce((sum,n)=>sum+n,0n);
  requireReview(values.length===holdings.length && total>0n && values.every(n=>n>0n), 'Cannot price all positions.');
  const targetValues = splitAmount(total,targets.map(t=>t.weightBps));
  const sells:StrategyStep[]=[];
  const buys:{asset:LegKey; deficit:bigint}[]=[];
  let reclaimed=0n;
  for (const [i,h] of holdings.entries()) {
    const at=targets.findIndex(t=>t.asset===h.asset);
    const excess=values[i]-(targetValues[at]??0n);
    if (excess<=0n) continue;
    const quantity=BigInt(h.raw)*excess/values[i];
    if (!quantity) continue;
    sells.push({action:'withdraw',asset:h.asset,amountRaw:String(quantity),expectedPosition:h.raw});
    reclaimed+=values[i]*quantity/BigInt(h.raw);
  }
  if (!reclaimed || reclaimed*10000n<total*BigInt(deadbandBps)) return [];
  for(const [i,t] of targets.entries()) {
    const at=holdings.findIndex(h=>h.asset===t.asset);
    const deficit=targetValues[i]-(values[at]??0n);
    if (deficit>0n) buys.push({asset:t.asset,deficit});
  }
  const need=buys.reduce((s,b)=>s+b.deficit,0n);
  requireReview(need>0n && buys.length>0, 'No assets need an increase.');
  // Cap reinvestment again at the sum of actual minima when withdrawal steps confirm.
  const budget=reclaimed*9900n/10000n;
  const steps = [...sells];
  for (const {asset,deficit} of buys) {
    const amount=budget*deficit/need;
    requireReview(amount>0n, 'Rebalance amount is too small.');
    steps.push({action:'deposit',asset,amountRaw:String(amount),
      expectedPosition:holdings.find(h=>h.asset===asset)?.raw??'0'});
  }
  return steps;
}

export async function strategyPlan(body:Record<string,unknown>) {
  const id=strategyKey(body.strategyId),owner=walletKey(body.ownerAddress);
  const action=body.action;
  requireReview(action==='deposit'||action==='withdraw'||action==='recover'||action==='rebalance'||action==='holdings',
    'Select a supported strategy action.');
  const source=settlementAsset(id);
  const amount=action==='deposit' ? amountRaw(body.amountUi,ASSETS[source].decimals) : 0n;
  const [holdings,markets]=await Promise.all([
    mainnetRead(rpc=>readPositions(rpc,owner,id)),
    (action==='deposit'||action==='rebalance') && ALLOWED_LEGS[id].length>1 ? marketData() : Promise.resolve([]),
  ]);
  const market=markets.find(m=>m.strategyId===id);
  const targets=market?.targets ?? allocation(id,[]);
  const result={strategyId:id,source,ownerAddress:owner.toBase58(),action,holdings,targets,protocolFeeBps:0};
  if (action==='holdings') {
    if (id==='guarded-jupsol') {
      const { multiplyAddress }=await import('./strategy-guarded.js');
      const open=await mainnetRead(rpc=>rpc.getAccountInfo(multiplyAddress(owner),'confirmed'));
      return {...result,steps:[],checkLoan:!!open};
    }
    return {...result,steps:[]};
  }
  if (action==='deposit') return {...result,steps:depositSteps(amount,targets,holdings)};
  requireReview(holdings.length>0, 'There are no tokens in this strategy for the connected wallet.');
  if (action!=='rebalance') {
    requireReview(typeof body.withdrawBps==='number', 'Select how much to withdraw.');
    return {...result,steps:redemptionSteps(action,holdings,body.withdrawBps)};
  }
  requireReview(targets.length>=2, 'No live multi-asset target is available for rebalancing.');
  const values:bigint[]=[];
  try {
    for(const h of holdings) values.push(await redemptionEstimate(source,h.asset,BigInt(h.raw)));
  } catch {
    throw new ReviewError('Unable to value every position. You can still withdraw the original tokens.');
  }
  const total=values.reduce((s,n)=>s+n,0n);
  let checkpoint;
  if (id==='kelly-alpha') {
    const vault=(await fetchSolanaVaults({timeoutMs:6500})).vaults.find(v=>v.strategyKey===id);
    const jlpRate=vault?.allocations.find(l=>l.asset==='jlp')?.apyPct;
    const stableRate=vault?.allocations.find(l=>l.asset===targets.find(t=>t.asset!=='jlp')?.asset)?.apyPct;
    requireReview(jlpRate!=null && stableRate!=null, 'Live Kelly rates are unavailable.');
    checkpoint=kellyCheckpoint(total,holdings,body.checkpoint);
    const bps=computeKellyTarget(jlpRate,stableRate,total,BigInt(checkpoint.peak),BigInt(checkpoint.locked));
    requireReview(bps>0 && bps<10000,'Review your balance before rebalancing.');
    for(const t of targets) t.weightBps=t.asset==='jlp'?bps:10000-bps;
  }
  const steps=rebalanceSteps(holdings,values,targets,id==='kelly-alpha'?600:100);
  return {...result,steps,checkpoint,estimatedValue:uiAmount(total,ASSETS[source].decimals),
    notice:steps.length ? undefined : 'Positions are within the rebalance threshold. No trade is needed.'};
}
