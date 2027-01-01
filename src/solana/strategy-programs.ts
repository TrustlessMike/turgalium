import { POSITIONS, MAINNET_GUARD, MAINNET_VAULT, type StrategyKey } from './strategy-policy.js';
export { POSITIONS, type StrategyKey } from './strategy-policy.js';
import { createHash } from 'node:crypto';
import { Connection, PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';

// Never substitute a devnet address when mainnet is unavailable.
export const STRATEGY_PROGRAMS = {
  mainnet: {
    genesis: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    guard: new PublicKey(MAINNET_GUARD),
    vault: new PublicKey(MAINNET_VAULT),
    authority: new PublicKey('5wszinNqRMc3HMZtRC7zos1pKkTekKtzAnB7U3hLEtPE'),
  },
  devnet: {
    genesis: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    guard: new PublicKey('G7fD54QmdBEyUEMSJcgFQWNzGxVpYKsvoimAsWwqN9Z9'),
    vault: new PublicKey('8ix3BCZLdngAzDtUNTyD3S61mD5qLBRQbxnHNZcoUKfy'),
    authority: new PublicKey('42m6hWaNokB6VB1Pe97sPRGw3BZaJH5sNLC3QLp5JEgE'),
  },
} as const;

export type ProgramPair = Pick<typeof STRATEGY_PROGRAMS.mainnet, 'guard' | 'vault'>;
export const PROGRAM_HASHES = {
  guard: '5f02b81061f73c5a8bf8cfee49f492ca724b2548a544962c10567ca531d2c942',
  vault: '5eb414f42ce52e28d293fae7df9622737e2997a5604f2706dd08a8783582b505',
};
const LOADER = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
export function positionAddress(owner: PublicKey, strategy: StrategyKey, mint: PublicKey,
    programs: ProgramPair = STRATEGY_PROGRAMS.mainnet) {
  if (!Object.hasOwn(POSITIONS, strategy)) throw new Error('Unsupported strategy.');
  return PublicKey.findProgramAddressSync([
    Buffer.from('tg-position-v2'), owner.toBuffer(), Buffer.from([POSITIONS[strategy]]), mint.toBuffer(),
  ], programs.vault)[0];
}

const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({pubkey, isWritable, isSigner});

export function positionInstruction(args: {
  owner: PublicKey; strategy: StrategyKey; liquid: PublicKey; mint: PublicKey;
  action: 'deposit' | 'withdraw' | 'deposit-output'; amount: bigint; baseline?: bigint;
}, programs: ProgramPair = STRATEGY_PROGRAMS.mainnet) {
  const {owner, strategy, liquid, mint, action, amount, baseline = 0n} = args;
  const position = positionAddress(owner, strategy, mint, programs);
  if (amount <= 0n || (action !== 'deposit-output' && baseline !== 0n) || liquid.equals(position)) {
    throw new Error('Invalid position transfer.');
  }
  const data = Buffer.alloc(19);
  data.set([2, {deposit:1, withdraw:2, 'deposit-output':3}[action], POSITIONS[strategy]]);
  data.writeBigUInt64LE(amount, 3);
  data.writeBigUInt64LE(baseline, 11);
  return new TransactionInstruction({programId:programs.vault, data, keys:[
    meta(owner,true,true), meta(liquid,true), meta(position,true), meta(mint),
    meta(SystemProgram.programId), meta(TOKEN_PROGRAM_ID),
  ]});
}

export function guardInstruction(args: {
  owner: PublicKey; source: PublicKey; destination: PublicKey; phase: 'before' | 'after';
  expires: bigint; beforeIn: bigint; beforeOut: bigint; maxDebit: bigint; minCredit: bigint;
}, programs: ProgramPair = STRATEGY_PROGRAMS.mainnet) {
  const {owner, source, destination, phase, expires, beforeIn, beforeOut, maxDebit, minCredit} = args;
  if (maxDebit <= 0n || minCredit <= 0n || beforeIn < maxDebit || source.equals(destination)) {
    throw new Error('Invalid settlement limits.');
  }
  const data = Buffer.alloc(42);
  data.set([2, phase === 'before' ? 0 : 1]);
  [expires, beforeIn, beforeOut, maxDebit, minCredit].forEach((n,i) => data.writeBigUInt64LE(n, 2 + i*8));
  return new TransactionInstruction({programId:programs.guard, data, keys:[
    meta(owner,false,true), meta(source), meta(destination),
  ]});
}

/** Validate the chain, upgradeable loader's pointers, authority, and deployed bytes at one finalized slot. */
export async function checkStrategyPrograms(connection: Connection, cluster: keyof typeof STRATEGY_PROGRAMS) {
  const programs = STRATEGY_PROGRAMS[cluster];
  if (await connection.getGenesisHash() !== programs.genesis) throw new Error('Unexpected Solana network.');
  const ids = [programs.guard, programs.vault];
  const accounts = ids.map(id => PublicKey.findProgramAddressSync([id.toBuffer()], LOADER)[0]);
  const {context, value} = await connection.getMultipleAccountsInfoAndContext([...ids, ...accounts], 'finalized');
  function read(kind:'guard'|'vault', index: number) {
    const executable = value[index], data = value[index+2];
    const address = ids[index].toBase58();
    if (!executable && !data) return {address, active:false, state:'absent' as const};
    if (!executable?.executable || !executable.owner.equals(LOADER) || executable.data.length !== 36 ||
        executable.data.readUInt32LE(0) !== 2 || !executable.data.subarray(4).equals(accounts[index].toBuffer()) ||
        !data || data.executable || !data.owner.equals(LOADER) || data.data.length <= 45 ||
        data.data.readUInt32LE(0) !== 3 || data.data[12] !== 1 ||
        !data.data.subarray(13,45).equals(programs.authority.toBuffer())) {
      return {address, active:false, state:'unexpected program or authority' as const};
    }
    const hash = createHash('sha256').update(data.data.subarray(45)).digest('hex');
    const active = hash === PROGRAM_HASHES[kind];
    return {address, active, state:active ? 'active' : 'unexpected bytecode', hash,
      deployedSlot: Number(data.data.readBigUInt64LE(4))};
  }
  const guard = read('guard',0), vault = read('vault',1);
  return {cluster, slot:context.slot, guard, vault, active:guard.active && vault.active};
}
