import {getConnectedSolanaAddress, isUserRejectedError, signAndSendSolanaVersionedTx} from './wallets.js?v=17';

const descriptions = {
  'guarded-jupsol': ['Guarded jupSOL','Start with unleveraged jupSOL. Borrowing requires a separate review and can cause liquidation.'],
  'kelly-alpha': ['Kelly Alpha','Start with 60% JLP and 40% USDC yield. Review changes to the allocation as yields and your balance change.'],
  'vol-harvest': ['Volatility Harvest','85% JLP and 15% USDC yield. JLP can lose value when traders profit or markets fall.'],
  'sol-lst': ['Peak SOL','Three liquid staking tokens weighted by current staking yields. A token can trade below the SOL it represents.'],
  'usdc-core': ['USDC Core','Split USDC across Kamino Prime and Jupiter Earn. Borrowers, smart contracts and USDC can all introduce losses.'],
  jupiter_lend_usdc: ['Jupiter Earn USDC','Supply USDC for jlUSDC. Interest varies and withdrawals depend on available liquidity.'],
  kamino_prime_usdc: ['Kamino USDC Prime','Supply USDC for Kamino Prime shares. Withdrawals depend on available liquidity. No farm staking.'],
  kamino_usdc: ['Kamino USDC Lending','Supply USDC directly to the Kamino Main Market reserve for cTokens. Redemption depends on reserve liquidity.'],
};
const symbols={jupsol:'jupSOL',jitosol:'JitoSOL',hylosol:'hyloSOL',msol:'mSOL',inf:'INF',jlp:'JLP',
  kamino_usdc:'Kamino USDC cTokens',kamino_prime_usdc:'Kamino Prime shares',jupiter_lend_usdc:'jlUSDC'};
const modes={deposit:'Deposit',withdraw:'Withdraw',recover:'Get tokens',rebalance:'Rebalance'};
const s={id:'guarded-jupsol',action:'deposit',amount:'',percent:'100',owner:null,markets:null,
  holdings:null,plan:null,quote:null,guard:null,busy:'',error:'',notice:'',epoch:0,open:false};
const host=()=>document.getElementById('strategyDesk');
function revealDesk(behavior='instant') {
  const root=host();
  if(!root)return;
  const navBottom=document.querySelector('.app-topbar')?.getBoundingClientRect().bottom||0;
  root.style.scrollMarginTop=Math.ceil(Math.max(0,navBottom)+12)+'px';
  root.scrollIntoView({block:'start',behavior});
}
const storageKey=owner=>'tg-strategy-v2:'+owner;
const checkpointKey=owner=>'tg-kelly-v2:'+owner;
const wallet=()=>getConnectedSolanaAddress()||null;
const loanAction=action=>['open-loop','close-loop','close-wallet'].includes(action);
const source=()=>['sol-lst','guarded-jupsol'].includes(s.id)?'SOL':'USDC';
const selected=()=>s.markets?.strategies?.find(item=>item.strategyId===s.id);
function el(tag,text,cls='') {
  const node=document.createElement(tag);
  if(cls) node.className=cls;
  if(text!==undefined) node.textContent=text;
  return node;
}
function button(text,fn,primary=false) {
  const b=el('button',text,primary?'sd-primary':'sd-secondary');
  b.type='button';
  b.disabled=!!s.busy;
  b.addEventListener('click',fn);
  return b;
}
function external(label,path) {
  const a=el('a',label);
  a.href='https://explorer.solana.com/'+path;
  a.target='_blank';a.rel='noopener noreferrer';
  return a;
}
function info(label,value) {
  const r=el('div',undefined,'sd-row');
  r.append(typeof label==='string'?el('span',label):label,typeof value==='string'?el('strong',value):value);
  return r;
}
function units(n,decimals) {
  const v=BigInt(n).toString().padStart(decimals+1,'0');
  return (v.slice(0,-decimals)+'.'+v.slice(-decimals)).replace(/\.?0+$/,'');
}
function load(key) {
  try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}
}
function save(plan) {
  if(!plan?.ownerAddress) return;
  const key=storageKey(plan.ownerAddress);
  localStorage.setItem(key,JSON.stringify(plan));
  if(!load(key)) throw new Error('Enable storage so your transaction can be checked after a wallet switch.');
}
function restore() {
  const p=s.owner&&load(storageKey(s.owner));
  if(p && p.ownerAddress===s.owner && Object.hasOwn(descriptions,p.strategyId) && Array.isArray(p.steps) &&
    Number.isInteger(p.index) && p.index>=0 && p.index<p.steps.length) {
    s.plan=p;s.id=p.strategyId;s.action=p.action;
    s.notice=p.pending?'Check your previous transaction before continuing.':'Continue the remaining steps. Completed transactions are already in your wallet.';
  }
}
async function api(path,body) {
  const res=await fetch('/api/solana/strategies'+path,{cache:'no-store',signal:AbortSignal.timeout(53000),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data) throw new Error(data?.error||'Unable to check Solana right now. Try again.');
  return data;
}
let marketRequest;
async function refresh() {
  const epoch=++s.epoch;
  s.markets=null;s.holdings=null;s.guard=null;
  if(!marketRequest) marketRequest=api('').finally(()=>{marketRequest=null;});
  const status=marketRequest.then(markets=>{if(epoch===s.epoch)s.markets=markets;},err=>{
    if(epoch===s.epoch)s.markets=null;
    throw err;
  });
  const jobs=[status];
  if(s.owner) {
    const holdings=api('/plan',{ownerAddress:s.owner,strategyId:s.id,action:'holdings'}).then(p=>{
      if(epoch!==s.epoch || p.ownerAddress!==s.owner || p.strategyId!==s.id)return;
      s.holdings=p.holdings;
      return p;
    });
    jobs.push(holdings);
    if(s.id==='guarded-jupsol')jobs.push(Promise.allSettled([holdings,status]).then(async ([result])=>{
      if(epoch!==s.epoch || (result.status==='fulfilled'&&!result.value?.checkLoan))return;
      // A failed position read must not hide a separate Kamino obligation.
      const exitOnly=result.status==='rejected'||!s.markets?.programs?.active;
      const loan=await api('/guarded',{ownerAddress:s.owner,exitOnly});
      if(epoch===s.epoch && loan.ownerAddress===s.owner && loan.hasDebt)s.guard=loan;
    }));
  }
  render();
  const results=await Promise.allSettled(jobs);
  if(epoch!==s.epoch)return;
  const failure=results.find(x=>x.status==='rejected');
  if (failure) s.error=failure.reason?.message||'Holdings unavailable. Refresh to try again.';
  render();
}
function select(id,action='deposit',amount='') {
  if(!Object.hasOwn(descriptions,id)||s.busy||s.plan)return;
  s.id=id;s.last=[];s.action=action;s.amount=amount;s.percent='100';s.notice='';s.error='';s.quote=null;
  refresh();
}
export function openStrategyDesk(id,action='deposit',amount='') {
  if(!Object.hasOwn(descriptions,id))return;
  document.getElementById('appTabSolYield')?.click();
  activateStrategyDesk();
  select(id,action,String(amount||''));
  requestAnimationFrame(()=>revealDesk('smooth'));
}
export function activateStrategyDesk() {
  if(!host())return;
  s.open=true;
  if(wallet()!==s.owner)changeWallet();
  else if(!s.busy)refresh();
}
function changeWallet() {
  if(s.owner){s.amount='';s.action='deposit';s.percent='100';}
  s.owner=wallet();s.last=[];s.plan=null;s.quote=null;s.notice='';s.error='';s.busy='';
  restore();
  refresh();
}
window.addEventListener('turgalium:wallet-changed',()=>{if(s.open&&wallet()!==s.owner)changeWallet();});
window.addEventListener('storage',ev=>{
  if(!s.busy&&s.owner&&ev.key===storageKey(s.owner)){s.plan=null;s.quote=null;restore();refresh();}
});

async function run(label,fn) {
  if(s.busy)return;
  if(!wallet()){document.getElementById('connectSolBtn')?.click();return;}
  if(s.owner!==wallet()){changeWallet();return;}
  const owner=s.owner,before=s.plan,quote=s.quote;
  s.error='';s.notice='';s.busy=label;render();
  try{await fn(owner);}
  catch(e){if(s.owner===owner)s.error=e?.message||'Could not complete this step. Check your wallet.';}
  finally{if(s.owner===owner){
    s.busy='';render();
    if(s.plan!==before||s.quote!==quote)revealDesk();
    if(s.error)host()?.querySelector('.sd-error')?.scrollIntoView({block:'nearest'});
  }}
}
function checkWallet(owner) {
  if(owner!==s.owner||owner!==wallet())throw new Error('Your connected wallet changed. Review the new wallet before continuing.');
}
async function validatePlan(p,owner) {
  const bad=()=>{throw new Error('The plan differs from your selection. Refresh the allocation.');};
  if(p.ownerAddress!==owner||p.strategyId!==s.id||p.action!==s.action||p.source!==source()||p.protocolFeeBps!==0||
    !Array.isArray(p.steps)||p.steps.length>8||!Array.isArray(p.holdings))bad();
  const held=new Map(p.holdings.map(h=>[h.asset,h.raw]));
  if(held.size!==p.holdings.length||p.steps.some(t=>!Object.hasOwn(symbols,t.asset)||
      !/^[1-9]\d{0,19}$/.test(t.amountRaw)||t.expectedPosition!==(held.get(t.asset)??'0'))||
      new Set(p.steps.map(t=>t.asset)).size!==p.steps.length)bad();
  if(s.action==='deposit') {
    const {validAllocation}=await import('/vendor/solana-web3.js?v=3');
    checkWallet(owner);
    if(!Array.isArray(p.targets)||!validAllocation(s.id,p.targets)||p.steps.length!==p.targets.length)bad();
    const total=p.steps.reduce((sum,t)=>sum+BigInt(t.amountRaw),0n);
    if(!/^\d+(\.\d+)?$/.test(s.amount)||units(total,source()==='SOL'?9:6)!==s.amount.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,''))bad();
    let left=total;
    for(const [i,step] of p.steps.entries()){
      const t=p.targets[i],value=i===p.steps.length-1?left:total*BigInt(t.weightBps)/10000n;
      if(step.action!=='deposit'||step.asset!==t.asset||BigInt(step.amountRaw)!==value)bad();
      left-=value;
    }
  } else if(s.action==='withdraw'||s.action==='recover'){
    const bps=BigInt(Math.round(Number(s.percent)*100));
    const expected=p.holdings.filter(h=>BigInt(h.raw)*bps/10000n>0n);
    if(!expected.length||p.steps.length!==expected.length||p.steps.some((step,i)=>step.action!==s.action||
      expected[i].asset!==step.asset||BigInt(step.amountRaw)!==BigInt(expected[i].raw)*bps/10000n))bad();
  } else if(s.action==='rebalance') {
    if(p.steps.length && (p.steps[0].action!=='withdraw'||p.steps.at(-1).action!=='deposit'||
      p.steps.some(t=>!['withdraw','deposit'].includes(t.action))))bad();
  } else bad();
}
async function start(owner) {
  if(load(storageKey(owner))){restore();return;}
  const withdraw=s.action==='withdraw'||s.action==='recover';
  if(withdraw&&!/^(?:100(?:\.0{1,2})?|\d{1,2}(?:\.\d{1,2})?)$/.test(s.percent))throw new Error('Enter a percentage between 0.01 and 100.');
  const p=await api('/plan',{ownerAddress:owner,strategyId:s.id,action:s.action,amountUi:s.amount,
    withdrawBps:withdraw?Math.round(Number(s.percent)*100):undefined,
    checkpoint:s.id==='kelly-alpha'?load(checkpointKey(owner)):undefined});
  checkWallet(owner);
  await validatePlan(p,owner);
  checkWallet(owner);
  if(p.checkpoint&&s.id==='kelly-alpha'&&s.action==='rebalance')localStorage.setItem(checkpointKey(owner),JSON.stringify(p.checkpoint));
  if(!p.steps.length){s.notice=p.notice||'No changes needed.';return;}
  s.plan={...p,planId:crypto.randomUUID(),index:0,receipts:[],budget:'0',pending:null};
  s.quote=null;
}
async function review(owner) {
  const p=s.plan;
  if(!p||p.pending)return;
  const step=p.steps[p.index];
  if(p.action==='rebalance'&&step.action==='deposit'&&BigInt(step.amountRaw)>BigInt(p.budget))
    throw new Error('The withdrawal proceeds are too low. Stop and review your new balances.');
  const loop=loanAction(step.action);
  const quote=loop
    ? await api('/multiply',{ownerAddress:owner,action:step.action,expectedPosition:step.expectedPosition,
        expectedObligation:step.expectedObligation,acceptLiquidationRisk:step.acceptLiquidationRisk})
    : await api('/prepare',{strategyId:p.strategyId,ownerAddress:owner,step});
  checkWallet(owner);
  if(s.plan!==p || quote.strategyId!==s.id || quote.ownerAddress!==owner || quote.cluster!=='mainnet' ||
    quote.protocolFeeBps!==0 || (loop ? quote.action!==step.action || quote.positionBefore!==step.expectedPosition ||
      (step.action==='close-wallet' && (quote.obligation!==step.expectedObligation || quote.position!==undefined)) :
      quote.step.asset!==step.asset || quote.step.action!==step.action || quote.step.amountRaw!==step.amountRaw))
    throw new Error('Quote differs from your plan. Refresh the review.');
  if(p.action==='rebalance'&&source()==='SOL'&&BigInt(quote.sourceBefore)>0n)
    throw new Error('Unwrap existing wSOL before rebalancing so your sale proceeds are available as SOL.');
  s.quote=quote;
  setTimeout(()=>{if(s.quote===quote)render();},Math.max(1,quote.expiresAt-Date.now()+10));
}
async function checkReceipt(owner,attempts=1) {
  const p=s.plan;
  if(!p?.pending)return;
  for(let i=0;i<attempts;i++) {
    if(i) await new Promise(r=>setTimeout(r,2000));
    const receipt=await api('/receipt',{ownerAddress:owner,...p.pending});
    checkWallet(owner);
    if(s.plan!==p)return;
    if(receipt.state==='pending')continue;
    if(receipt.state==='expired') {
      localStorage.removeItem(storageKey(owner));
      s.plan=null;s.quote=null;s.amount='';s.action='deposit';s.last=p.receipts.slice();
      s.notice='The transaction expired without a matching receipt. Check your balances and wallet history before starting a new plan.';
      await refresh();
      return;
    }
    if(receipt.state==='failed') {
      p.pending=null;save(p);s.quote=null;
      throw new Error('Solana reported a failed transaction. No other step was submitted. Check network fees before retrying.');
    }
    if(receipt.state!=='confirmed'||!receipt.signature)throw new Error('Confirmation unavailable.');
    const step=p.steps[p.index];
    if(p.action==='rebalance')p.budget=String(BigInt(p.budget)+(step.action==='withdraw'?BigInt(p.pending.minimumRaw):-BigInt(step.amountRaw)));
    p.receipts.push(receipt.signature);
    p.index++;p.pending=null;s.quote=null;
    if(p.index===p.steps.length) {
      localStorage.removeItem(storageKey(owner));
      s.plan=null;s.amount='';s.last=p.receipts.slice();s.action='deposit';
      s.notice=p.action==='open-loop'?'Loan opened. Monitor the position and close it manually to repay the debt.':
        p.action==='close-wallet'?'Loan closed. Remaining jupSOL was returned to your wallet.':
        p.action==='close-loop'?'Loan closed. The remaining jupSOL is now in your strategy.':
        p.steps.length===1?'Transaction confirmed on Solana.':'All '+p.steps.length+' transactions confirmed on Solana.';
      if(p.strategyId==='kelly-alpha'&&!p.checkpoint)localStorage.removeItem(checkpointKey(owner));
      window.dispatchEvent(new CustomEvent('turgalium:solana-mutated',{detail:{source:'strategy',address:owner}}));
      await refresh();
      if(p.checkpoint&&s.holdings?.length&&s.owner===owner&&s.id===p.strategyId) {
        p.checkpoint.balances=s.holdings.map(h=>h.asset+'='+h.raw).join(',');
        localStorage.setItem(checkpointKey(owner),JSON.stringify(p.checkpoint));
      }
    } else {
      save(p);
      s.notice='Step '+p.index+' confirmed. Each remaining step requires your approval.';
    }
    return;
  }
  s.notice='Confirmation pending. You can check again without signing twice.';
}
async function sign(owner) {
  if(navigator.locks) return navigator.locks.request(storageKey(owner),{ifAvailable:true},lock=>{
    if(!lock)throw new Error('A wallet approval is already open in another tab.');
    return submitReview(owner);
  });
  return submitReview(owner);
}
async function submitReview(owner) {
  const p=s.plan,q=s.quote;
  if(!p||!q||p.pending)return;
  if(q.expiresAt<=Date.now()){s.quote=null;throw new Error('Quote expired. Review a new one.');}
  const current=load(storageKey(owner));
  if((p.index>0&&!current) || (current && (current.pending||current.planId!==p.planId||current.index!==p.index||JSON.stringify(current.steps)!==JSON.stringify(p.steps)))) {
    s.quote=null;restore();throw new Error('Another tab has a transaction in progress. Check its status first.');
  }
  checkWallet(owner);
  p.pending={signature:null,messageId:q.messageId,minimumRaw:q.minimumRaw,simulatedSlot:q.simulatedSlot,
    blockhash:q.blockhash,lastValidBlockHeight:q.lastValidBlockHeight};
  try{save(p);}catch(e){p.pending=null;throw e;}
  let sent;
  try{
    sent=await signAndSendSolanaVersionedTx(q.transactionBase64,{flow:'strategy',expectedFeePayer:owner,
      autoConnect:false,review:q,step:p.steps[p.index],strategyId:p.strategyId});
  }catch(e) {
    if(isUserRejectedError(e)||/Pre-sign check failed|before signing/.test(e?.message||'')){
      p.pending=null;save(p);s.quote=null;
      throw new Error(isUserRejectedError(e)?'Signature cancelled. Confirmed steps are unchanged.':e.message);
    }
    throw new Error('Wallet response interrupted. Check the original transaction before trying again.');
  }
  p.pending.signature=sent.signature;save(p);
  checkWallet(owner);s.busy='Checking confirmation…';s.quote=null;render();
  await checkReceipt(owner,6);
}
function abandon() {
  if(s.plan?.pending||s.busy)return;
  if(s.plan?.index)s.notice='Stopped. Earlier transactions remain in your wallet. You can withdraw those holdings.';
  localStorage.removeItem(storageKey(s.owner));s.plan=null;s.quote=null;s.error='';s.amount='';s.action='deposit';
  refresh();
}
function borrowing(box) {
  const g=s.guard;
  const active=!!s.markets?.programs?.active;
  const panel=el('details',undefined,'sd-borrow');
  panel.open=!!g;
  panel.append(el('summary',g?.hasDebt?'Repay Kamino loan':'Kamino borrowing · up to 7.5×'));
  if(!g?.hasDebt)panel.append(el('p','Opening a loan uses your full Guarded jupSOL balance as collateral. You must monitor and repay it yourself. Liquidation can take your collateral.'));
  if(!g){
    panel.append(button(active?'Check borrowing conditions':'Check existing loan',()=>run('Reading Kamino and your position…',async owner=>{
      const state=await api('/guarded',{ownerAddress:owner,exitOnly:!active});
      checkWallet(owner);
      if(state.ownerAddress!==owner)throw new Error('Lending account mismatch.');
      s.guard=state;
    })));
  } else {
    const signal=g.signal;
    if(signal){
      panel.append(info('3-day average spread',signal.ema.toFixed(2)+' pp'),info('Daily spread',signal.spot.toFixed(2)+' pp'),
        el('p','As of '+signal.asOf+'. Entry requires spreads of 0.70 and 0.55 percentage points and six days in spot.'));
    } else if(!g.hasDebt)panel.append(el('p',active?'Recent borrowing rates are incomplete. New borrowing is paused.':
      'New borrowing is paused until both strategy programs are verified.'));
    if(g.hasDebt) {
      panel.append(el('p','Kamino lending account'),external(g.obligation,'address/'+g.obligation));
      if(signal?.exit)panel.append(el('p','The exit threshold has been reached. Review repayment now.'));
      if(!active||g.walletExitOnly)panel.append(el('p','Return to strategy is paused. Direct repayment sends remaining jupSOL to your wallet.'));
      panel.append(el('p','Repayment swaps part of your collateral for SOL to settle the loan. It requires Kamino, a swap quote and a successful simulation. Liquidation risk continues until repayment confirms.'));
      if(g.canClose===false)panel.append(el('p','Unwrap your existing wSOL before reviewing repayment.'));
      const help=el('details');
      help.append(el('summary','If repayment is unavailable'),
        el('p','Use the lending account above to identify your jupSOL/SOL loan in Kamino’s Main Market. Make sure the wallet and account match. Get tokens cannot repay a loan.'));
      const guide=el('a','Kamino repayment guide ↗');
      guide.href='https://docs.kamino.com/build/developers/borrow/operations/repay';
      guide.target='_blank';guide.rel='noopener noreferrer';
      help.append(guide);panel.append(help);
    } else if(!g.canOpen)panel.append(el('p',g.walletExitOnly?'No Guarded jupSOL loan found.':'Stay in spot. Completed holding days in this position: '+g.heldDays+'.'));
    if(g.canOpen||g.hasDebt) {
      const close=g.hasDebt;
      const check=el('input');check.type='checkbox';
      if(!close){
        const line=el('label',undefined,'sd-consent');
        line.append(check,el('span','I understand that borrowing against '+g.amountUi+' jupSOL can cause liquidation.'));
        panel.append(line);
      }
      const reviewLoan=action=>run('Simulating Kamino transaction…',async owner=>{
        if(!close&&!check.checked)throw new Error('Review the risk of liquidation first.');
        if(load(storageKey(owner))){restore();return;}
        const step=action==='close-wallet'?{action,asset:'jupsol',expectedObligation:g.obligation}:
          {action,asset:'jupsol',expectedPosition:g.amountRaw,acceptLiquidationRisk:!close&&check.checked};
        s.plan={strategyId:s.id,planId:crypto.randomUUID(),action,ownerAddress:owner,index:0,steps:[step],pending:null,receipts:[]};
        const plan=s.plan;
        try{await review(owner);}catch(err){if(s.plan===plan)s.plan=null;throw err;}
      });
      if(close) {
        if(active && !g.walletExitOnly) {
          const back=button('Repay and return jupSOL to strategy',()=>reviewLoan('close-loop'));
          back.disabled=!!s.busy||g.canClose===false;
          panel.append(back);
        }
        const direct=button('Repay and return jupSOL to wallet',()=>reviewLoan('close-wallet'),!active||g.walletExitOnly);
        direct.disabled=!!s.busy||g.canClose===false;
        panel.append(direct);
      } else {
        const preview=button('Review borrowing',()=>reviewLoan('open-loop'));
        const validate=()=>{preview.disabled=!!s.busy||!active||!check.checked;};
        check.onchange=validate;validate();panel.append(preview);
      }
    }
  }
  box.append(panel);
}
function showPlan(box) {
  const p=s.plan,q=s.quote,step=p.steps[p.index];
  const loop=loanAction(step.action);
  box.append(el('h3',descriptions[p.strategyId][0]+' · Step '+(p.index+1)+' of '+p.steps.length));
  if(p.action==='rebalance') {
    box.append(info('Estimated value',p.estimatedValue+' '+source()));
    for(const t of p.targets)box.append(info('Target '+symbols[t.asset],(t.weightBps/100)+'%'));
    if(p.checkpoint)box.append(info('Observed peak',units(p.checkpoint.peak,6)+' USDC'),
      info('Set aside for lending',units(p.checkpoint.locked,6)+' USDC'));
  }
  if(loop)box.append(el('p',step.action==='open-loop'?'Borrow SOL against your jupSOL. Liquidation is possible.':
    step.action==='close-wallet'?'Repay all SOL debt and keep remaining jupSOL in your wallet. This transaction does not use the Turgalium programs.':
    'Repay all SOL debt and return the remaining collateral to your strategy.'));
  if(!loop)
  for(const [i,t] of p.steps.entries()){
    const deposit=t.action==='deposit',symbol=deposit?source():symbols[t.asset];
    const decimals=source()==='SOL'?9:6;
    const amount=units(t.amountRaw,decimals)+' '+symbol;
    const label=deposit?'Into '+symbols[t.asset]:t.action==='recover'?'To wallet':'Redeem to '+source();
    const row=info(label,i<p.index?external('Confirmed ↗','tx/'+p.receipts[i]):amount);
    if(i===p.index)row.classList.add('sd-current');
    box.append(row);
  }
  if(p.steps.length>1)box.append(el('p','Each step is a separate transaction. Stopping leaves confirmed steps in your wallet.'));
  if(p.pending) {
    if(p.pending.signature)box.append(external('View transaction ↗','tx/'+p.pending.signature));
    box.append(button('Check confirmation',()=>run('Checking confirmation…',owner=>checkReceipt(owner)),true));
    return;
  }
  if(q && q.expiresAt>Date.now()){
    if(loop) {
      box.append(info('Borrowing account',external('Kamino ↗','address/'+q.obligation)),
        info('Collateral',q.collateralUi+' jupSOL'),info('SOL debt',q.debtSol+' SOL'),
        info('Borrow APY',Number(q.borrowApy).toFixed(2)+'%'),info('Leverage',q.leverage+'×'),
        info('Loan to value',q.ltvPct+'%'),info('Liquidation threshold',q.liquidationPct+'%'));
      if(q.action==='close-wallet')box.append(info('Swap from collateral',units(q.swapRaw,9)+' jupSOL'),
        info('Estimated wallet return',q.minimumUi+' jupSOL'));
      else if(q.action==='close-loop')box.append(info('Return at least',q.minimumUi+' jupSOL'));
      else box.append(info('From your position',units(q.positionBefore,9)+' jupSOL'));
      box.append(info('Network fee',units(q.feeLamports,9)+' SOL'),
        info(q.walletCostLamports<0?'Net wallet refund':'Net wallet cost',units(Math.abs(q.walletCostLamports),9)+' SOL'),
        el('p','Simulation passed. Net wallet change includes fees and account rent. Borrowing rates and liquidation risk can change.'));
    } else box.append(el('h3',q.venue),info('You send',q.inputUi+' '+q.inputSymbol),
      info('Expected',q.expectedUi+' '+q.outputSymbol),info('Minimum received',q.minimumUi+' '+q.outputSymbol),
      info('Network fee',units(q.feeLamports,9)+' SOL'),info('Account rent up to',units(q.rentLamports,9)+' SOL'),
      el('p','Simulation passed. Solana rent is returned when the corresponding account closes. A failed transaction can still cost a network fee.'));
    const approve=button('Approve in wallet',()=>run('Waiting for your wallet…',sign),true);
    if(step.action!=='close-wallet'&&!s.markets?.programs?.active)approve.disabled=true;
    box.append(approve);
  } else {
    const next=button(q?'Refresh expired quote':'Review step '+(p.index+1),()=>run('Simulating transaction…',review),true);
    next.disabled=!!s.busy||(step.action!=='close-wallet'&&!s.markets?.programs?.active);
    box.append(next);
    if(!s.markets?.programs?.active)box.append(button('Check mainnet again',refresh));
  }
  box.append(button(p.index?'Stop remaining steps':'Back',abandon));
}

function render() {
  const root=host();if(!root||!s.open)return;
  const field=document.activeElement?.id==='strategyAmount'?document.activeElement:null;
  const selection=field?[field.selectionStart,field.selectionEnd]:null;
  const box=el('div',undefined,'sd-panel');
  const header=el('div',undefined,'sd-top');
  header.append(el('h2','Invest on Solana'),button('Refresh',()=>{s.error='';refresh();}));
  box.append(header);
  const active=s.markets?.programs?.active;
  const status=el('div',undefined,'sd-status');
  if(active) {
    status.append('Mainnet · ',external('Guard ↗','address/'+s.markets.programs.guard.address),' · ',
      external('Positions ↗','address/'+s.markets.programs.vault.address));
  } else status.textContent=s.markets||s.error?'Mainnet programs unverified. Transactions that use them are paused.':'Checking mainnet programs…';
  box.append(status);
  if(s.plan)showPlan(box);
  else {
    const selectLabel=el('label','Strategy');
    const list=el('select');list.id='strategyChoice';list.disabled=!!s.busy;
    for(const [key,[name]] of Object.entries(descriptions))list.add(new Option(name,key,false,key===s.id));
    list.onchange=()=>select(list.value);
    selectLabel.append(list);box.append(selectLabel,el('p',descriptions[s.id][1]));
    const market=selected();
    if(market?.targets.length) {
      const mix=el('div',undefined,'sd-mix');
      for(const t of market.targets)mix.append(el('span',(t.weightBps/100)+'% '+t.symbol));
      box.append(mix);
    }
    if(s.owner) {
      box.append(info('Wallet',s.owner.slice(0,5)+'…'+s.owner.slice(-5)));
      if(s.holdings===null)box.append(el('p',s.error?'Balance unavailable.':'Loading positions…'));
      else if(!s.holdings.length)box.append(el('p',s.guard?.hasDebt?'Your collateral is in Kamino. Review repayment below.':'No tokens in this strategy yet.'));
      else for(const h of s.holdings)box.append(info(external(h.symbol+' ↗','address/'+h.address),h.amountUi+' '+h.symbol));
    }
    const showBorrowing=s.owner && s.id==='guarded-jupsol';
    if(showBorrowing && s.guard?.hasDebt)borrowing(box);
    const actions=el('div',undefined,'sd-actions');
    for(const [key,label] of Object.entries(modes)) {
      if(key==='rebalance'&&['guarded-jupsol','kamino_usdc','kamino_prime_usdc','jupiter_lend_usdc'].includes(s.id))continue;
      const b=button(label,()=>{s.action=key;s.notice='';s.error='';render();});
      b.setAttribute('aria-pressed',String(key===s.action));actions.append(b);
    }
    box.append(actions);
    if(s.action==='recover')box.append(el('p','Move the original tokens to your wallet. No swap or redemption is required.'));
    if(s.action==='rebalance')box.append(el('p',s.id==='kelly-alpha'
      ?'Review changes of at least 6 percentage points. When value rises over 1.5% above the last peak on this device, allocate 20% of the gain to lending, capped at 35% of the position. Deposits and withdrawals reset this history.'
      :'Review sales and purchases to restore the current allocation. Proceeds can differ from quotes.'));
    else {
      const deposit=s.action==='deposit';
      const amountLabel=el('label',deposit?'Amount in '+source():'Percentage of each holding');
      const field=el('input');field.id='strategyAmount';field.type='text';field.inputMode='decimal';
      field.placeholder=deposit?'0.00':'100';field.autocomplete='off';field.maxLength=24;field.disabled=!!s.busy;
      field.value=deposit?s.amount:s.percent;
      field.oninput=()=>{if(deposit)s.amount=field.value.trim();else s.percent=field.value.trim();};
      amountLabel.append(field);box.append(amountLabel);
    }
    const go=button(s.owner?'Review '+modes[s.action].toLowerCase():'Connect Solana wallet',()=>run('Checking allocation…',start),true);
    if(s.owner&&!active)go.disabled=true;
    if(s.owner && active && (s.action==='deposit'||s.action==='rebalance') && market&&!market.targets.length) {
      box.append(el('p','Current rates are unavailable. You can still withdraw existing positions.'));
      go.disabled=true;
    }
    box.append(go);
    if(showBorrowing && !s.guard?.hasDebt)borrowing(box);
    for(const signature of s.last||[])box.append(external('Confirmed transaction ↗','tx/'+signature));
  }
  const state=el('div',s.busy||s.error||s.notice,s.error?'sd-error':'sd-notice');
  state.setAttribute('role',s.error?'alert':'status');box.append(state);
  box.append(el('p','0% Turgalium fee. You approve each transaction. No automatic trades. Strategies can lose value.','sd-foot'));
  root.replaceChildren(box);
  if(selection&&!s.busy){
    const next=root.querySelector('#strategyAmount');
    next?.focus({preventScroll:true});
    next?.setSelectionRange(...selection);
  }
}
