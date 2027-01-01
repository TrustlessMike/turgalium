import { createHash } from 'node:crypto';
import { PublicKey, TransactionInstruction } from '@solana/web3.js';

/**
 * Deterministic undeployed program ID for `programs/turgalium-vault` (Solana Rust Vault program).
 * Explicitly reports `deployed: false` until deployed to mainnet-beta.
 */
const DETERMINISTIC_VAULT_SEED = createHash('sha256')
  .update('turgalium:solana:program:turgalium-vault:v1')
  .digest();

export const TURGALIUM_VAULT_PROGRAM_ID = new PublicKey(DETERMINISTIC_VAULT_SEED);
export const TURGALIUM_VAULT_PROGRAM_ID_STR = TURGALIUM_VAULT_PROGRAM_ID.toBase58();

export const VAULT_SEED_PREFIX = Buffer.from('tg_vault', 'utf8');
export const POSITION_SEED_PREFIX = Buffer.from('tg_pos', 'utf8');
export const VAULT_PERFORMANCE_FEE_BPS = 0 as const;
export const VAULT_MANAGEMENT_FEE_BPS = 0 as const;

export const TURGALIUM_VAULT_DEPLOYMENT_STATUS = Object.freeze({
  deployed: false as const,
  protocolFeeBps: 0 as const,
  performanceFeeBps: VAULT_PERFORMANCE_FEE_BPS,
  managementFeeBps: VAULT_MANAGEMENT_FEE_BPS,
  solanaProgramId: TURGALIUM_VAULT_PROGRAM_ID_STR,
  evmContractName: 'TurgaliumVault' as const,
  statusLabel: 'Check mainnet availability' as const,
});

export function deriveTurgaliumVaultPda(
  baseMint: string | PublicKey,
  vaultId: number | bigint,
  programId: PublicKey = TURGALIUM_VAULT_PROGRAM_ID
): { pda: PublicKey; pdaStr: string; bump: number } {
  const mintPk = typeof baseMint === 'string' ? new PublicKey(baseMint) : baseMint;
  const idBuf = Buffer.alloc(8);
  idBuf.writeBigUInt64LE(BigInt(vaultId), 0);
  const [pda, bump] = PublicKey.findProgramAddressSync(
    [VAULT_SEED_PREFIX, mintPk.toBuffer(), idBuf],
    programId
  );
  return { pda, pdaStr: pda.toBase58(), bump };
}

export function deriveUserVaultPositionPda(
  vaultPda: string | PublicKey,
  owner: string | PublicKey,
  programId: PublicKey = TURGALIUM_VAULT_PROGRAM_ID
): { pda: PublicKey; pdaStr: string; bump: number } {
  const vaultPk = typeof vaultPda === 'string' ? new PublicKey(vaultPda) : vaultPda;
  const ownerPk = typeof owner === 'string' ? new PublicKey(owner) : owner;
  const [pda, bump] = PublicKey.findProgramAddressSync(
    [POSITION_SEED_PREFIX, vaultPk.toBuffer(), ownerPk.toBuffer()],
    programId
  );
  return { pda, pdaStr: pda.toBase58(), bump };
}

export function encodeVaultDepositData(assetsRaw: bigint, minSharesOut: bigint = 1n): Buffer {
  const buf = Buffer.alloc(17);
  buf.writeUInt8(1, 0); // tag 1 = Deposit
  buf.writeBigUInt64LE(assetsRaw, 1);
  buf.writeBigUInt64LE(minSharesOut, 9);
  return buf;
}

export function encodeVaultWithdrawData(sharesRaw: bigint, minAssetsOut: bigint = 1n): Buffer {
  const buf = Buffer.alloc(17);
  buf.writeUInt8(2, 0); // tag 2 = Withdraw
  buf.writeBigUInt64LE(sharesRaw, 1);
  buf.writeBigUInt64LE(minAssetsOut, 9);
  return buf;
}

export function encodeVaultInvestCrankIx(
  vaultPda: string | PublicKey,
  programId: PublicKey = TURGALIUM_VAULT_PROGRAM_ID
): TransactionInstruction {
  const vaultPk = typeof vaultPda === 'string' ? new PublicKey(vaultPda) : vaultPda;
  return new TransactionInstruction({
    programId,
    keys: [{ pubkey: vaultPk, isSigner: false, isWritable: true }],
    data: Buffer.from([4]), // tag 4 = permissionless InvestCrank
  });
}
