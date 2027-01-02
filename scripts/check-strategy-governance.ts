// Read-only release check. Uses public, finalized RPC state and a local Foundry build.
// No wallet, signer, credentials or broadcast path.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {Connection} from '@solana/web3.js';
import {deploymentOwnership, type TurgaliumDeploymentsManifest} from '../src/defi/aave-unwind.js';
import {checkStrategyPrograms, STRATEGY_PROGRAMS} from '../src/solana/strategy-programs.js';

const manifest:TurgaliumDeploymentsManifest=JSON.parse(readFileSync('contracts/deployments.json','utf8'));
const flash=manifest.deployments.find(d=>d.chainId===143 && d.contractName==='TurgaliumFlashUnwind');
assert(flash,'Missing Monad FlashUnwind deployment');
const address=flash.address;
const bytecode=JSON.parse(readFileSync('out/TurgaliumFlashUnwind.sol/TurgaliumFlashUnwind.json','utf8'))
  .deployedBytecode.object;
assert.match(bytecode,/^0x(?:[a-fA-F0-9]{2})+$/);
const monad=['https://rpc.monad.xyz','https://rpc-mainnet.monadinfra.com'];
const solana=['https://api.mainnet-beta.solana.com','https://solana-rpc.publicnode.com'];

async function readRpc(url:string,payload:string,attempt=0):Promise<Response> {
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},
    body:payload,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(response.status===429 && attempt<2) {
    const retryAfter=Number(response.headers.get('retry-after'));
    await response.body?.cancel();
    assert(Number.isFinite(retryAfter) && retryAfter<=60,url+' rate limited, retry later');
    await delay(1000*Math.max(retryAfter,3*2**attempt));
    return readRpc(url,payload,attempt+1);
  }
  assert(response.ok,url+' HTTP '+response.status);
  return response;
}

async function eth(url:string,method:'eth_chainId'|'eth_getBlockByNumber'|'eth_getCode'|'eth_call',params:unknown[]) {
  const response=await readRpc(url,JSON.stringify({jsonrpc:'2.0',id:1,method,params}));
  const body=await response.json();
  assert(!body.error && body.id===1 && body.result!=null,url+' failed '+method);
  return body.result;
}

async function controls(url:string,block:string) {
  assert.equal(Number(await eth(url,'eth_chainId',[])),143);
  const header=await eth(url,'eth_getBlockByNumber',[block,false]);
  assert.equal(header.number,block);
  assert.match(header.hash,/^0x[\da-f]{64}$/i);
  const runtime=await eth(url,'eth_getCode',[address,block]);
  const runtimeSHA256=createHash('sha256').update(Buffer.from(runtime.slice(2),'hex')).digest('hex');
  assert(runtime.toLowerCase()===bytecode.toLowerCase(),'Monad runtime differs from the build');
  async function word(data:string) {
    const value=await eth(url,'eth_call',[{to:address,data},block]);
    assert.match(value,/^0x[\da-f]{64}$/i);
    return value as string;
  }
  async function account(selector:string) {
    const value=await word(selector);
    assert.match(value,/^0x0{24}/);
    return '0x'+value.slice(-40).toLowerCase();
  }
  const owner=await account('0x8da5cb5b');
  const nominee=await account('0xe30c3978');
  const paused=await word('0x5c975abb');
  const ownership=deploymentOwnership(owner,nominee,manifest.targetOwner,manifest.deployer);
  const state={block:Number(block),hash:header.hash,address,runtimeSHA256,owner,nominee,ownership,paused:BigInt(paused)!==0n};
  assert(ownership==='pending'||ownership==='accepted',JSON.stringify(state));
  assert(!state.paused,JSON.stringify(state));
  return state;
}

const tips=await Promise.all(monad.map(url=>eth(url,'eth_getBlockByNumber',['finalized',false])));
const height=Math.min(...tips.map(t=>Number(t.number)));
assert(Number.isSafeInteger(height) && height>=flash.blockNumber);
const observations=await Promise.all(monad.map(url=>controls(url,'0x'+height.toString(16))));
assert.deepEqual(observations[0],observations[1],'Monad finality or controls disagree');
const programs=await Promise.all(solana.map(async url=>{
  const rpc=new Connection(url,{commitment:'finalized',disableRetryOnRateLimit:true,
    fetch:(input,init)=>fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(15000)})});
  const result=await checkStrategyPrograms(rpc,'mainnet');
  assert(result.active,JSON.stringify({url,...result}));
  return {url,...result};
}));
for(const name of ['guard','vault'] as const)assert.deepEqual(programs[0][name],programs[1][name]);
console.log(JSON.stringify({checkedAt:new Date().toISOString(),monad:{providers:monad,...observations[0]},
  solana:{programs,sharedUpgradeAuthority:String(STRATEGY_PROGRAMS.mainnet.authority),
    multisigPolicy:'Not established by the loader records'}},null,2));
