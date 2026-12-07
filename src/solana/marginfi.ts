import { PublicKey } from '@solana/web3.js';

/**
 * Marginfi v2 / Project 0 Mainnet Program ID (verified on-chain).
 * Pure read-only on-chain decoder — zero private keys, zero external SDK dependencies.
 */
export const MARGINFI_PROGRAM_ID = 'MFv2hWf31Z9kbCa1snEPYctwafyhdvnV7FZnsebVacA';

/** Verified Anchor 8-byte account discriminators (`sha256("account:<Name>")[0..8]`). */
export const MARGINFI_ACCOUNT_DISCRIMINATOR = Buffer.from('43b2826d7e721c2a', 'hex');
export const MARGINFI_BANK_DISCRIMINATOR = Buffer.from('8e31a6f2324261bc', 'hex');

const MARGINFI_ACCOUNT_MIN_BYTES = 1736; // 8 disc + 32 group + 32 authority + 16 * 104 balances
const MARGINFI_ACCOUNT_BALANCES_OFFSET = 72;
const MARGINFI_BALANCE_STRIDE = 104;
const MARGINFI_MAX_BALANCES = 16;

const MARGINFI_BANK_MIN_BYTES = 1432;
const MARGINFI_BANK_EMODE_TAG_OFFSET = 920;
const MARGINFI_BANK_EMODE_ENTRIES_OFFSET = 944;
const MARGINFI_BANK_EMODE_ENTRY_STRIDE = 40;
const MARGINFI_BANK_EMODE_MAX_ENTRIES = 10;
const MARGINFI_BANK_CACHE_BASE_RATE_OFFSET = 1376;
const MARGINFI_BANK_CACHE_LEND_RATE_OFFSET = 1380;
const MARGINFI_BANK_CACHE_BORROW_RATE_OFFSET = 1384;
const MARGINFI_BANK_CACHE_ORACLE_PRICE_OFFSET = 1408;

const U32_MAX = 4_294_967_295;
const POW_2_48 = 281_474_976_710_656; // 2^48
const FRAC_48_MASK = (1n << 48n) - 1n;

export interface MarginfiEmodeEntry {
  collateralBankEmodeTag: number;
  flags: number;
  assetWeightInit: number;
  assetWeightMaint: number;
}

export interface DecodedMarginfiBalanceSlot {
  slotIndex: number;
  bankAddress: string;
  bankAssetTag: number;
  assetShares: number;
  liabilityShares: number;
  lastUpdate: number;
}

export interface DecodedMarginfiAccount {
  accountAddress: string;
  groupAddress: string;
  authority: string;
  balances: DecodedMarginfiBalanceSlot[];
}

export interface DecodedMarginfiBank {
  bankAddress: string;
  mint: string;
  mintDecimals: number;
  groupAddress: string;
  assetShareValue: number;
  liabilityShareValue: number;
  assetWeightInit: number;
  assetWeightMaint: number;
  liabilityWeightInit: number;
  liabilityWeightMaint: number;
  emodeTag: number;
  emodeEntries: MarginfiEmodeEntry[];
  /** Cached on-chain lending APR in percent (e.g. 6.32 for 6.32%). */
  lendingAprPct: number | null;
  /** Cached on-chain borrow APR in percent (e.g. 6.77 for 6.77%). */
  borrowingAprPct: number | null;
  /** Cached on-chain oracle price in USD when populated and finite. */
  lastOraclePriceUsd: number | null;
  utilizationPct: number | null;
}

export interface EvaluatedMarginfiLeg {
  bankAddress: string;
  mint: string;
  decimals: number;
  amountUi: number;
  amountRaw: string;
  priceUsd: number | null;
  usdValue: number | null;
  oraclePriceUsd: number | null;
  supplyAprPct: number | null;
  borrowAprPct: number | null;
  effectiveMaintWeight: number;
  emodeApplied: boolean;
}

export interface EvaluatedMarginfiAccount {
  accountAddress: string;
  groupAddress: string;
  deposits: EvaluatedMarginfiLeg[];
  borrows: EvaluatedMarginfiLeg[];
  totalDepositUsd: number;
  totalBorrowUsd: number;
  netEquityUsd: number;
  ltvPct: number | null;
  healthFactor: number | null;
  healthStatus: 'healthy' | 'caution' | 'at_risk';
  isIsolatedBadDebt: boolean;
  emodeActive: boolean;
  incompleteBanks: boolean;
  weightedBorrowAprPct: number | null;
}

/**
 * Decodes a Marginfi Anchor/bytemuck WrappedI80F48 (16-byte signed little-endian fixed point
 * with 48 fractional bits) into an IEEE-754 floating-point number.
 */
export function readMarginfiI80F48(buf: Buffer, offset: number): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 16 > buf.length) return 0;
  const lo = buf.readBigUInt64LE(offset);
  const hi = buf.readBigInt64LE(offset + 8);
  const raw = (hi << 64n) | lo;
  if (raw === 0n) return 0;
  const sign = raw < 0n ? -1 : 1;
  const abs = raw < 0n ? -raw : raw;
  const intPart = abs >> 48n;
  const fracPart = abs & FRAC_48_MASK;
  return sign * (Number(intPart) + Number(fracPart) / POW_2_48);
}

/**
 * Encodes a finite JS number into a 16-byte Marginfi WrappedI80F48 (used by unit tests).
 */
export function writeMarginfiI80F48(buf: Buffer, offset: number, value: number): void {
  const sign = value < 0 ? -1n : 1n;
  const abs = Math.abs(value);
  const intPart = BigInt(Math.floor(abs));
  const fracPart = BigInt(Math.round((abs - Math.floor(abs)) * POW_2_48));
  let raw = sign * ((intPart << 48n) + fracPart);
  if (raw < 0n) {
    raw = (1n << 128n) + raw;
  }
  const mask64 = (1n << 64n) - 1n;
  buf.writeBigUInt64LE(raw & mask64, offset);
  buf.writeBigUInt64LE((raw >> 64n) & mask64, offset + 8);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round6(v: number): number {
  return Math.round(v * 1_000_000) / 1_000_000;
}

function decodeCachedRatePct(rawU32: number): number | null {
  if (!Number.isFinite(rawU32) || rawU32 < 0) return null;
  if (rawU32 === 0) return 0;
  // Marginfi v1.4/v1.5 BankCache stores rates scaled to u32::MAX = 1000% (10.0)
  const pct = (rawU32 / U32_MAX) * 1000;
  if (!Number.isFinite(pct) || pct < 0 || pct > 1000) return null;
  return round2(pct);
}

/**
 * Decodes a raw MarginfiAccount binary buffer (base64-decoded account data).
 * Enforces the verified 8-byte Anchor MarginfiAccount discriminator.
 */
export function decodeMarginfiAccountData(
  accountAddress: string,
  buf: Buffer
): DecodedMarginfiAccount | null {
  if (buf.length < MARGINFI_ACCOUNT_MIN_BYTES) return null;
  if (!buf.subarray(0, 8).equals(MARGINFI_ACCOUNT_DISCRIMINATOR)) return null;
  try {
    const groupAddress = new PublicKey(buf.subarray(8, 40)).toBase58();
    const authority = new PublicKey(buf.subarray(40, 72)).toBase58();
    const balances: DecodedMarginfiBalanceSlot[] = [];

    for (let i = 0; i < MARGINFI_MAX_BALANCES; i += 1) {
      const off = MARGINFI_ACCOUNT_BALANCES_OFFSET + i * MARGINFI_BALANCE_STRIDE;
      const active = buf[off];
      if (active !== 1) continue;
      const bankAddress = new PublicKey(buf.subarray(off + 1, off + 33)).toBase58();
      const bankAssetTag = buf[off + 33];
      const assetShares = readMarginfiI80F48(buf, off + 40);
      const liabilityShares = readMarginfiI80F48(buf, off + 56);
      const lastUpdate = Number(buf.readBigUInt64LE(off + 88));
      if (assetShares <= 0 && liabilityShares <= 0) continue;
      balances.push({
        slotIndex: i,
        bankAddress,
        bankAssetTag,
        assetShares: Math.max(0, assetShares),
        liabilityShares: Math.max(0, liabilityShares),
        lastUpdate: Number.isFinite(lastUpdate) ? lastUpdate : 0,
      });
    }

    return {
      accountAddress,
      groupAddress,
      authority,
      balances,
    };
  } catch {
    return null;
  }
}

/**
 * Decodes a raw Marginfi Bank binary buffer (v1.4/v1.5 layout with BankCache + EmodeSettings).
 */
export function decodeMarginfiBankData(
  bankAddress: string,
  buf: Buffer
): DecodedMarginfiBank | null {
  if (buf.length < MARGINFI_BANK_MIN_BYTES) return null;
  if (!buf.subarray(0, 8).equals(MARGINFI_BANK_DISCRIMINATOR)) return null;
  try {
    const mint = new PublicKey(buf.subarray(8, 40)).toBase58();
    const mintDecimals = buf[40];
    if (mintDecimals > 18) return null;
    const groupAddress = new PublicKey(buf.subarray(41, 73)).toBase58();
    const assetShareValue = readMarginfiI80F48(buf, 80);
    const liabilityShareValue = readMarginfiI80F48(buf, 96);
    const totalLiabilityShares = readMarginfiI80F48(buf, 256);
    const totalAssetShares = readMarginfiI80F48(buf, 272);
    const assetWeightInit = readMarginfiI80F48(buf, 296);
    const assetWeightMaint = readMarginfiI80F48(buf, 312);
    const liabilityWeightInit = readMarginfiI80F48(buf, 328);
    const liabilityWeightMaint = readMarginfiI80F48(buf, 344);

    if (
      !Number.isFinite(assetShareValue) ||
      assetShareValue <= 0 ||
      !Number.isFinite(liabilityShareValue) ||
      liabilityShareValue <= 0
    ) {
      return null;
    }

    const emodeTag = buf.readUInt16LE(MARGINFI_BANK_EMODE_TAG_OFFSET);
    const emodeEntries: MarginfiEmodeEntry[] = [];
    for (let e = 0; e < MARGINFI_BANK_EMODE_MAX_ENTRIES; e += 1) {
      const off = MARGINFI_BANK_EMODE_ENTRIES_OFFSET + e * MARGINFI_BANK_EMODE_ENTRY_STRIDE;
      const cTag = buf.readUInt16LE(off);
      if (cTag === 0) continue;
      const flags = buf[off + 2];
      const wInit = readMarginfiI80F48(buf, off + 8);
      const wMaint = readMarginfiI80F48(buf, off + 24);
      if (Number.isFinite(wMaint) && wMaint > 0 && wMaint <= 1.25) {
        emodeEntries.push({
          collateralBankEmodeTag: cTag,
          flags,
          assetWeightInit: Number.isFinite(wInit) && wInit > 0 && wInit <= 1.25 ? wInit : wMaint,
          assetWeightMaint: wMaint,
        });
      }
    }

    const rawBaseRate = buf.readUInt32LE(MARGINFI_BANK_CACHE_BASE_RATE_OFFSET);
    const rawLendRate = buf.readUInt32LE(MARGINFI_BANK_CACHE_LEND_RATE_OFFSET);
    const rawBorrowRate = buf.readUInt32LE(MARGINFI_BANK_CACHE_BORROW_RATE_OFFSET);
    const lendingAprPct = decodeCachedRatePct(rawLendRate);
    const decodedBorrow = decodeCachedRatePct(rawBorrowRate);
    const borrowingAprPct =
      decodedBorrow !== null && decodedBorrow > 0
        ? decodedBorrow
        : rawBorrowRate === 0 && rawBaseRate > 0
        ? decodeCachedRatePct(rawBaseRate)
        : decodedBorrow;

    const rawOracle = readMarginfiI80F48(buf, MARGINFI_BANK_CACHE_ORACLE_PRICE_OFFSET);
    const lastOraclePriceUsd =
      Number.isFinite(rawOracle) && rawOracle > 1e-8 && rawOracle < 10_000_000
        ? rawOracle
        : null;

    const totalAssets = totalAssetShares * assetShareValue;
    const totalLiabs = totalLiabilityShares * liabilityShareValue;
    const utilizationPct =
      totalAssets > 0 && totalLiabs >= 0
        ? round2(Math.min(100, (totalLiabs / totalAssets) * 100))
        : null;

    const safeAssetWeightInit =
      Number.isFinite(assetWeightInit) && assetWeightInit >= 0 && assetWeightInit <= 1
        ? assetWeightInit
        : 0;
    const safeAssetWeightMaint =
      Number.isFinite(assetWeightMaint) && assetWeightMaint >= 0 && assetWeightMaint <= 1
        ? assetWeightMaint
        : 0;
    const safeLiabWeightInit =
      Number.isFinite(liabilityWeightInit) && liabilityWeightInit >= 1 && liabilityWeightInit <= 10
        ? liabilityWeightInit
        : 1;
    const safeLiabWeightMaint =
      Number.isFinite(liabilityWeightMaint) && liabilityWeightMaint >= 1 && liabilityWeightMaint <= 10
        ? liabilityWeightMaint
        : 1;

    return {
      bankAddress,
      mint,
      mintDecimals,
      groupAddress,
      assetShareValue,
      liabilityShareValue,
      assetWeightInit: safeAssetWeightInit,
      assetWeightMaint: safeAssetWeightMaint,
      liabilityWeightInit: safeLiabWeightInit,
      liabilityWeightMaint: safeLiabWeightMaint,
      emodeTag,
      emodeEntries,
      lendingAprPct,
      borrowingAprPct,
      lastOraclePriceUsd,
      utilizationPct,
    };
  } catch {
    return null;
  }
}

/**
 * Evaluates a decoded MarginfiAccount against decoded Banks and live prices,
 * faithfully applying Marginfi E-Mode maintenance weights when active liabilities
 * define boosted collateral weights for the collateral bank's `emode_tag`.
 */
export function evaluateMarginfiAccount(
  account: DecodedMarginfiAccount,
  banksByAddress: Map<string, DecodedMarginfiBank>,
  livePricesByMint: Map<string, number>
): EvaluatedMarginfiAccount | null {
  const activeBorrows: Array<{ slot: DecodedMarginfiBalanceSlot; bank: DecodedMarginfiBank; ui: number; rawStr: string }> = [];
  const activeDeposits: Array<{ slot: DecodedMarginfiBalanceSlot; bank: DecodedMarginfiBank; ui: number; rawStr: string }> = [];
  let incompleteBanks = false;

  for (const slot of account.balances) {
    const bank = banksByAddress.get(slot.bankAddress);
    if (!bank) {
      incompleteBanks = true;
      continue;
    }
    const scale = Math.pow(10, bank.mintDecimals);
    const depRawNum = slot.assetShares * bank.assetShareValue;
    const borRawNum = slot.liabilityShares * bank.liabilityShareValue;
    const depUi = depRawNum / scale;
    const borUi = borRawNum / scale;
    const depRawStr = Number.isFinite(depRawNum) && depRawNum > 0 ? BigInt(Math.round(depRawNum)).toString() : '0';
    const borRawStr = Number.isFinite(borRawNum) && borRawNum > 0 ? BigInt(Math.round(borRawNum)).toString() : '0';
    if (depUi > 1e-9) activeDeposits.push({ slot, bank, ui: depUi, rawStr: depRawStr });
    if (borUi > 1e-9) activeBorrows.push({ slot, bank, ui: borUi, rawStr: borRawStr });
  }

  if (activeDeposits.length === 0 && activeBorrows.length === 0) return null;

  // Marginfi E-Mode: for a collateral bank with emodeTag > 0, if EVERY active borrow bank
  // has an emode entry for that collateral's emodeTag (and no balance slots failed bank decode!),
  // take the minimum matching assetWeightMaint when it strictly improves over standard weight.
  const resolveEffectiveMaintWeight = (
    collateralBank: DecodedMarginfiBank
  ): { weight: number; emodeApplied: boolean } => {
    const baseWeight = collateralBank.assetWeightMaint;
    if (incompleteBanks || activeBorrows.length === 0 || collateralBank.emodeTag === 0) {
      return { weight: baseWeight, emodeApplied: false };
    }
    let minEmodeWeight = Infinity;
    for (const b of activeBorrows) {
      const match = b.bank.emodeEntries.find(
        (e) => e.collateralBankEmodeTag === collateralBank.emodeTag
      );
      if (!match) {
        return { weight: baseWeight, emodeApplied: false };
      }
      if (match.assetWeightMaint < minEmodeWeight) {
        minEmodeWeight = match.assetWeightMaint;
      }
    }
    if (Number.isFinite(minEmodeWeight) && minEmodeWeight > baseWeight) {
      return { weight: minEmodeWeight, emodeApplied: true };
    }
    return { weight: baseWeight, emodeApplied: false };
  };

  let emodeActive = false;
  let totalDepositUsd = 0;
  let totalBorrowUsd = 0;
  let weightedCollateralMaintUsd = 0;
  let weightedLiabilityMaintUsd = 0;
  let borrowRateNumerator = 0;
  let borrowRateDenominator = 0;

  const deposits: EvaluatedMarginfiLeg[] = [];
  for (const { bank, ui, rawStr } of activeDeposits) {
    const spotPrice = livePricesByMint.get(bank.mint) ?? bank.lastOraclePriceUsd ?? null;
    const oraclePrice = bank.lastOraclePriceUsd ?? spotPrice;
    const usdValue = spotPrice !== null ? round2(ui * spotPrice) : null;
    const hfUsd = oraclePrice !== null ? ui * oraclePrice : usdValue ?? 0;
    const { weight, emodeApplied } = resolveEffectiveMaintWeight(bank);
    if (emodeApplied) emodeActive = true;
    if (usdValue !== null) totalDepositUsd += usdValue;
    weightedCollateralMaintUsd += hfUsd * weight;

    deposits.push({
      bankAddress: bank.bankAddress,
      mint: bank.mint,
      decimals: bank.mintDecimals,
      amountUi: round6(ui),
      amountRaw: rawStr,
      priceUsd: spotPrice,
      usdValue,
      oraclePriceUsd: oraclePrice,
      supplyAprPct: bank.lendingAprPct,
      borrowAprPct: bank.borrowingAprPct,
      effectiveMaintWeight: round6(weight),
      emodeApplied,
    });
  }

  const borrows: EvaluatedMarginfiLeg[] = [];
  for (const { bank, ui, rawStr } of activeBorrows) {
    const spotPrice = livePricesByMint.get(bank.mint) ?? bank.lastOraclePriceUsd ?? null;
    const oraclePrice = bank.lastOraclePriceUsd ?? spotPrice;
    const usdValue = spotPrice !== null ? round2(ui * spotPrice) : null;
    const hfUsd = oraclePrice !== null ? ui * oraclePrice : usdValue ?? 0;
    if (usdValue !== null) totalBorrowUsd += usdValue;
    weightedLiabilityMaintUsd += hfUsd * bank.liabilityWeightMaint;
    if (usdValue !== null && usdValue > 0 && bank.borrowingAprPct !== null) {
      borrowRateNumerator += usdValue * bank.borrowingAprPct;
      borrowRateDenominator += usdValue;
    }

    borrows.push({
      bankAddress: bank.bankAddress,
      mint: bank.mint,
      decimals: bank.mintDecimals,
      amountUi: round6(ui),
      amountRaw: rawStr,
      priceUsd: spotPrice,
      usdValue,
      oraclePriceUsd: oraclePrice,
      supplyAprPct: bank.lendingAprPct,
      borrowAprPct: bank.borrowingAprPct,
      effectiveMaintWeight: round6(bank.liabilityWeightMaint),
      emodeApplied: false,
    });
  }

  totalDepositUsd = round2(totalDepositUsd);
  totalBorrowUsd = round2(totalBorrowUsd);
  // Skip empty/micro-dust Marginfi accounts (< $0.01 deposit AND < $0.01 debt)
  if (totalDepositUsd < 0.01 && totalBorrowUsd < 0.01) return null;

  // Isolated Marginfi sub-accounts are non-recourse: when collateral is effectively zero/dust
  // behind underwater debt, flag as isolated bad debt so it does not subtract from other accounts' equity.
  const isIsolatedBadDebt =
    totalBorrowUsd >= 0.01 &&
    (totalDepositUsd < 0.01 || (totalDepositUsd < 1.0 && totalBorrowUsd > totalDepositUsd * 10));

  const netEquityUsd = isIsolatedBadDebt ? 0 : round2(totalDepositUsd - totalBorrowUsd);
  const ltvPct =
    !isIsolatedBadDebt && totalDepositUsd > 0 && totalBorrowUsd > 0
      ? round2((totalBorrowUsd / totalDepositUsd) * 100)
      : totalBorrowUsd === 0
      ? 0
      : null;

  let healthFactor: number | null = null;
  if (!isIsolatedBadDebt && !incompleteBanks && totalBorrowUsd > 0 && weightedLiabilityMaintUsd > 1e-6) {
    const rawHf = weightedCollateralMaintUsd / weightedLiabilityMaintUsd;
    if (Number.isFinite(rawHf) && rawHf >= 0) {
      healthFactor = round2(Math.min(rawHf, 999.99));
    }
  }

  const healthStatus: 'healthy' | 'caution' | 'at_risk' =
    totalBorrowUsd <= 0 || isIsolatedBadDebt
      ? 'healthy'
      : healthFactor !== null && healthFactor < 1.15
      ? 'at_risk'
      : healthFactor !== null && healthFactor < 1.5
      ? 'caution'
      : 'healthy';

  const weightedBorrowAprPct =
    borrowRateDenominator > 0 ? round2(borrowRateNumerator / borrowRateDenominator) : null;

  // Sort largest collateral leg first so debt summary attaches to the primary collateral row cleanly
  deposits.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));
  borrows.sort((a, b) => (b.usdValue ?? 0) - (a.usdValue ?? 0));

  return {
    accountAddress: account.accountAddress,
    groupAddress: account.groupAddress,
    deposits,
    borrows,
    totalDepositUsd,
    totalBorrowUsd,
    netEquityUsd,
    ltvPct,
    healthFactor,
    healthStatus,
    isIsolatedBadDebt,
    emodeActive,
    incompleteBanks,
    weightedBorrowAprPct,
  };
}
