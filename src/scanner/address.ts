import crypto from 'node:crypto';
import { keccak_256 } from '@noble/hashes/sha3';
import { EVM_CHAINS } from './chains.js';
import { evmJsonRpcCall } from './rpc.js';
import type { ChainFamily, CosmosChainId } from './types.js';

export const ZERO_EVM_ADDRESS = '0x0000000000000000000000000000000000000000';
export const ENS_REGISTRY_ADDRESS = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e';
export const ENS_RESOLVER_SELECTOR = '0178b8bf'; // resolver(bytes32)
export const ENS_ADDR_SELECTOR = '3b3b57de'; // addr(bytes32)

export const COSMOS_HRP_TO_CHAIN: Readonly<Record<string, CosmosChainId>> = Object.freeze({
  cosmos: 'cosmoshub',
  osmo: 'osmosis',
  noble: 'noble',
  celestia: 'celestia',
  inj: 'injective',
  neutron: 'neutron',
});

export type BitcoinAddressType = 'p2pkh' | 'p2sh' | 'p2wpkh' | 'p2wsh' | 'p2tr';
export type TronAddressFormat = 'base58check' | 'hex';
export type TonAddressFormat = 'friendly_base64url' | 'friendly_base64' | 'raw';

export interface AddressValidationResult<TMeta = Record<string, unknown>> {
  valid: boolean;
  normalized?: string;
  reason?: string;
  meta?: TMeta;
}

export interface DecodedBase58Check {
  version: number;
  payload: Uint8Array;
  rawPayload: Uint8Array;
}

export interface DecodedBech32Strict {
  hrp: string;
  words: number[];
  encoding: 'bech32' | 'bech32m';
}

export interface DetectedAddress {
  family: ChainFamily;
  normalized: string;
  ambiguous: boolean;
  possibleFamilies: ChainFamily[];
  disambiguationHint?: string;
  isEns?: boolean;
  cosmosChain?: CosmosChainId;
  cosmosChains?: CosmosChainId[];
  bitcoinType?: BitcoinAddressType;
  tronFormat?: TronAddressFormat;
  tonFormat?: TonAddressFormat;
}

export type EnsResolutionErrorCode = 'INVALID_NAME' | 'UNRESOLVED' | 'RPC_ERROR';

export class EnsResolutionError extends Error {
  readonly code: EnsResolutionErrorCode;
  readonly ensName: string;

  constructor(ensName: string, code: EnsResolutionErrorCode, message: string) {
    super(message);
    this.name = 'EnsResolutionError';
    this.code = code;
    this.ensName = ensName;
  }
}

// =====================================================================
// BASE58 & BASE58CHECK (Bitcoin P2PKH/P2SH, Tron)
// =====================================================================

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_ASCII = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  BASE58_ASCII[BASE58_ALPHABET.charCodeAt(i)] = i;
}

const HEX_ASCII = new Int8Array(128).fill(-1);
for (let c = 48; c <= 57; c += 1) HEX_ASCII[c] = c - 48;
for (let c = 65; c <= 70; c += 1) HEX_ASCII[c] = c - 55;
for (let c = 97; c <= 102; c += 1) HEX_ASCII[c] = c - 87;

function doubleSha256(data: Uint8Array): Buffer {
  const first = crypto.createHash('sha256').update(data).digest();
  return crypto.createHash('sha256').update(first).digest();
}

export function decodeBase58(input: string): Uint8Array | null {
  if (!input || typeof input !== 'string') return null;
  const len = input.length;

  let leadingZeros = 0;
  while (leadingZeros < len && input.charCodeAt(leadingZeros) === 49) {
    leadingZeros += 1;
  }

  const size = (((len - leadingZeros) * 733) / 1000 + 1) | 0;
  const b256 = new Uint8Array(size);
  let length = 0;

  for (let i = leadingZeros; i < len; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 128) return null;
    let carry = BASE58_ASCII[code];
    if (carry < 0) return null;

    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k -= 1, j += 1) {
      carry += 58 * b256[k];
      b256[k] = carry & 0xff;
      carry >>>= 8;
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b256[it] === 0) {
    it += 1;
  }

  const out = new Uint8Array(leadingZeros + (size - it));
  out.set(b256.subarray(it), leadingZeros);
  return out;
}

export function encodeBase58(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return '';
  let leadingZeros = 0;
  while (leadingZeros < len && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }

  const size = (((len - leadingZeros) * 138) / 100 + 1) | 0;
  const b58 = new Uint8Array(size);
  let length = 0;

  for (let i = leadingZeros; i < len; i += 1) {
    let carry = bytes[i];
    let j = 0;
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k -= 1, j += 1) {
      carry += 256 * b58[k];
      b58[k] = carry % 58;
      carry = (carry / 58) | 0;
    }
    length = j;
  }

  let it = size - length;
  while (it < size && b58[it] === 0) {
    it += 1;
  }

  const outLen = leadingZeros + (size - it);
  const codes = new Array<number>(outLen);
  for (let i = 0; i < leadingZeros; i += 1) codes[i] = 49; // '1'
  let p = leadingZeros;
  while (it < size) {
    codes[p++] = BASE58_ALPHABET.charCodeAt(b58[it++]);
  }
  return String.fromCharCode(...codes);
}

export function decodeBase58Check(input: string): DecodedBase58Check | null {
  const decoded = decodeBase58(input);
  if (!decoded || decoded.length < 5) return null;

  const rawPayload = decoded.subarray(0, decoded.length - 4);
  const providedChecksum = decoded.subarray(decoded.length - 4);
  const expectedChecksum = doubleSha256(rawPayload);

  if (
    providedChecksum[0] !== expectedChecksum[0] ||
    providedChecksum[1] !== expectedChecksum[1] ||
    providedChecksum[2] !== expectedChecksum[2] ||
    providedChecksum[3] !== expectedChecksum[3]
  ) {
    return null;
  }

  return {
    version: rawPayload[0],
    payload: rawPayload.subarray(1),
    rawPayload,
  };
}

export function encodeBase58Check(versionAndPayload: Uint8Array): string {
  const checksum = doubleSha256(versionAndPayload);
  const full = new Uint8Array(versionAndPayload.length + 4);
  full.set(versionAndPayload, 0);
  full[versionAndPayload.length] = checksum[0];
  full[versionAndPayload.length + 1] = checksum[1];
  full[versionAndPayload.length + 2] = checksum[2];
  full[versionAndPayload.length + 3] = checksum[3];
  return encodeBase58(full);
}

// =====================================================================
// STRICT BECH32 / BECH32M (BIP-173 & BIP-350)
// =====================================================================

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32_ASCII = new Int8Array(128).fill(-1);
for (let i = 0; i < BECH32_CHARSET.length; i += 1) {
  const lowerCode = BECH32_CHARSET.charCodeAt(i);
  BECH32_ASCII[lowerCode] = i;
  if (lowerCode >= 97 && lowerCode <= 122) {
    BECH32_ASCII[lowerCode - 32] = i;
  }
}
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;

function polymodStep(chk: number, v: number): number {
  const top = chk >>> 25;
  let next = ((chk & 0x1ffffff) << 5) ^ v;
  if (top & 1) next ^= 0x3b6a57b2;
  if (top & 2) next ^= 0x26508e6d;
  if (top & 4) next ^= 0x1ea119fa;
  if (top & 8) next ^= 0x3d4233dd;
  if (top & 16) next ^= 0x2a1462b3;
  return next;
}

export function decodeBech32Strict(raw: string): DecodedBech32Strict | null {
  if (!raw || typeof raw !== 'string') return null;
  const len = raw.length;
  if (len < 8 || len > 90) return null;

  let hasLower = false;
  let hasUpper = false;
  let sep = -1;
  for (let i = 0; i < len; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 33 || code > 126) return null;
    if (code >= 97 && code <= 122) hasLower = true;
    else if (code >= 65 && code <= 90) hasUpper = true;
    if (code === 49) sep = i; // '1'
  }
  // BIP-173 / BIP-350 strictly forbid mixed case
  if (hasLower && hasUpper) return null;
  if (sep < 1 || sep + 7 > len) return null;

  // Stream HRP expansion + data words directly through polymod with zero intermediate arrays
  let chk = 1;
  for (let i = 0; i < sep; i += 1) {
    let c = raw.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    chk = polymodStep(chk, c >>> 5);
  }
  chk = polymodStep(chk, 0);
  for (let i = 0; i < sep; i += 1) {
    let c = raw.charCodeAt(i);
    if (c >= 65 && c <= 90) c += 32;
    chk = polymodStep(chk, c & 31);
  }

  const dataLen = len - sep - 1;
  const wordLen = dataLen - 6;
  const words = new Array<number>(wordLen);
  for (let i = 0; i < dataLen; i += 1) {
    const code = raw.charCodeAt(sep + 1 + i);
    const val = code < 128 ? BECH32_ASCII[code] : -1;
    if (val < 0) return null;
    chk = polymodStep(chk, val);
    if (i < wordLen) words[i] = val;
  }

  const mod = chk >>> 0;
  if (mod !== BECH32_CONST && mod !== BECH32M_CONST) return null;

  const hrp = hasUpper ? raw.slice(0, sep).toLowerCase() : raw.slice(0, sep);
  return {
    hrp,
    words,
    encoding: mod === BECH32_CONST ? 'bech32' : 'bech32m',
  };
}

export function encodeBech32Strict(
  hrp: string,
  words: number[],
  encoding: 'bech32' | 'bech32m' = 'bech32'
): string {
  const cleanHrp = hrp.trim().toLowerCase();
  const specConst = encoding === 'bech32m' ? BECH32M_CONST : BECH32_CONST;

  let chk = 1;
  for (let i = 0; i < cleanHrp.length; i += 1) chk = polymodStep(chk, cleanHrp.charCodeAt(i) >>> 5);
  chk = polymodStep(chk, 0);
  for (let i = 0; i < cleanHrp.length; i += 1) chk = polymodStep(chk, cleanHrp.charCodeAt(i) & 31);
  for (let i = 0; i < words.length; i += 1) chk = polymodStep(chk, words[i]);
  for (let i = 0; i < 6; i += 1) chk = polymodStep(chk, 0);
  const polymod = (chk >>> 0) ^ specConst;

  const outChars = new Array<number>(words.length + 6);
  for (let i = 0; i < words.length; i += 1) {
    outChars[i] = BECH32_CHARSET.charCodeAt(words[i]);
  }
  for (let i = 0; i < 6; i += 1) {
    outChars[words.length + i] = BECH32_CHARSET.charCodeAt((polymod >>> (5 * (5 - i))) & 31);
  }
  return `${cleanHrp}1${String.fromCharCode(...outChars)}`;
}

export function convertBits(
  data: readonly number[],
  fromBits: number,
  toBits: number,
  pad: boolean
): number[] | null {
  let acc = 0;
  let bits = 0;
  const maxv = (1 << toBits) - 1;
  const out: number[] = [];

  for (let i = 0; i < data.length; i += 1) {
    const value = data[i];
    if (value < 0 || value >>> fromBits !== 0) return null;
    acc = (acc << fromBits) | value;
    bits += fromBits;
    while (bits >= toBits) {
      bits -= toBits;
      out.push((acc >>> bits) & maxv);
    }
  }

  if (pad) {
    if (bits > 0) {
      out.push((acc << (toBits - bits)) & maxv);
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    return null;
  }

  return out;
}

// =====================================================================
// CRC16-XMODEM (TON Friendly Address Checksum) — 256-entry lookup table
// =====================================================================

const CRC16_XMODEM_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i << 8;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 0x8000) !== 0 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  CRC16_XMODEM_TABLE[i] = c;
}

export function crc16Xmodem(data: Uint8Array): number {
  let crc = 0;
  for (let i = 0, len = data.length; i < len; i += 1) {
    crc = ((crc << 8) & 0xffff) ^ CRC16_XMODEM_TABLE[((crc >>> 8) ^ data[i]) & 0xff];
  }
  return crc;
}

// =====================================================================
// 1. EVM (EIP-55 Checksum) & ENS (.eth)
// =====================================================================

const EIP55_IN_BUF = new Uint8Array(40);
const EIP55_OUT_CODES = new Array<number>(42);
EIP55_OUT_CODES[0] = 48; // '0'
EIP55_OUT_CODES[1] = 120; // 'x'

export function toChecksumEvmAddress(address: string): string {
  const clean = address.trim();
  if (clean.length !== 42 || clean.charCodeAt(0) !== 48 || clean.charCodeAt(1) !== 120) {
    throw new Error(`Invalid EVM hex address: ${address}`);
  }
  for (let i = 0; i < 40; i += 1) {
    let code = clean.charCodeAt(i + 2);
    if (code >= 128 || HEX_ASCII[code] < 0) {
      throw new Error(`Invalid EVM hex address: ${address}`);
    }
    if (code >= 65 && code <= 70) code += 32; // lowercase ASCII
    EIP55_IN_BUF[i] = code;
  }
  const hash = keccak_256(EIP55_IN_BUF);
  for (let i = 0; i < 40; i += 1) {
    const ch = EIP55_IN_BUF[i];
    if (ch >= 97) {
      const byte = hash[i >>> 1];
      const nibble = (i & 1) === 0 ? byte >>> 4 : byte & 0x0f;
      EIP55_OUT_CODES[i + 2] = nibble >= 8 ? ch - 32 : ch;
    } else {
      EIP55_OUT_CODES[i + 2] = ch;
    }
  }
  return String.fromCharCode(...EIP55_OUT_CODES);
}

export function validateEvmHexAddress(
  address: string
): AddressValidationResult<{ checksummed: boolean }> {
  const clean = address.trim();
  if (clean.length !== 42 || clean.charCodeAt(0) !== 48 || clean.charCodeAt(1) !== 120) {
    return { valid: false, reason: 'Expected 0x followed by 40 hexadecimal characters.' };
  }
  let hasLower = false;
  let hasUpper = false;
  for (let i = 0; i < 40; i += 1) {
    let code = clean.charCodeAt(i + 2);
    if (code >= 128 || HEX_ASCII[code] < 0) {
      return { valid: false, reason: 'Expected 0x followed by 40 hexadecimal characters.' };
    }
    if (code >= 97) {
      hasLower = true;
    } else if (code >= 65) {
      hasUpper = true;
      code += 32;
    }
    EIP55_IN_BUF[i] = code;
  }

  const hash = keccak_256(EIP55_IN_BUF);
  let matchesInput = true;
  for (let i = 0; i < 40; i += 1) {
    const ch = EIP55_IN_BUF[i];
    let outCode = ch;
    if (ch >= 97) {
      const byte = hash[i >>> 1];
      const nibble = (i & 1) === 0 ? byte >>> 4 : byte & 0x0f;
      if (nibble >= 8) outCode = ch - 32;
    }
    EIP55_OUT_CODES[i + 2] = outCode;
    if (outCode !== clean.charCodeAt(i + 2)) {
      matchesInput = false;
    }
  }

  if (!hasLower || !hasUpper) {
    return {
      valid: true,
      normalized: String.fromCharCode(...EIP55_OUT_CODES),
      meta: { checksummed: false },
    };
  }

  if (!matchesInput) {
    return {
      valid: false,
      reason: 'Invalid EIP-55 mixed-case checksum on EVM address.',
    };
  }

  return { valid: true, normalized: clean, meta: { checksummed: true } };
}

const ENS_LABEL_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isValidEnsName(rawName: string): boolean {
  if (!rawName || typeof rawName !== 'string') return false;
  const clean = rawName.trim();
  if (!clean || clean.length > 255) return false;
  const lower = clean.toLowerCase();
  if (!lower.endsWith('.eth')) return false;

  const labels = lower.split('.');
  if (labels.length < 2) return false;
  if (labels[labels.length - 1] !== 'eth') return false;

  for (let i = 0; i < labels.length - 1; i += 1) {
    const label = labels[i];
    if (!label || !ENS_LABEL_REGEX.test(label)) return false;
  }

  return true;
}

export function validateEvmAddressOrEns(
  address: string
): AddressValidationResult<{ isEns: boolean }> {
  const clean = address.trim();
  if (isValidEnsName(clean)) {
    return { valid: true, normalized: clean.toLowerCase(), meta: { isEns: true } };
  }
  const hexRes = validateEvmHexAddress(clean);
  if (hexRes.valid) {
    return { valid: true, normalized: hexRes.normalized, meta: { isEns: false } };
  }
  return { valid: false, reason: hexRes.reason };
}

/**
 * Pure-TypeScript EIP-137 `namehash` using `@noble/hashes/sha3` keccak_256.
 */
export function ensNamehash(name: string): string {
  const clean = name.trim().toLowerCase();
  let node: Uint8Array = new Uint8Array(32);
  if (!clean) {
    return '0x' + Buffer.from(node).toString('hex');
  }
  const labels = clean.split('.').reverse();
  for (const label of labels) {
    const labelHash = keccak_256(Buffer.from(label, 'utf8'));
    const combined = new Uint8Array(64);
    combined.set(node, 0);
    combined.set(labelHash, 32);
    node = keccak_256(combined);
  }
  return '0x' + Buffer.from(node).toString('hex');
}

function decodeAbiAddressWord(hexResult: string | undefined): string | null {
  if (!hexResult || typeof hexResult !== 'string') return null;
  const stripped = hexResult.startsWith('0x') || hexResult.startsWith('0X')
    ? hexResult.slice(2).toLowerCase()
    : hexResult.toLowerCase();
  if (stripped.length < 64) return null;
  const word = stripped.slice(0, 64);
  if (!/^0{24}[0-9a-f]{40}$/.test(word)) return null;
  return '0x' + word.slice(24);
}

export interface ResolveEnsOptions {
  rpcUrls?: string[];
  timeoutMs?: number;
  rpcCall?: (
    rpcUrls: string[],
    method: string,
    params: unknown[],
    timeoutMs?: number
  ) => Promise<{ result?: string; error?: { message?: string; code?: number } }>;
}

/**
 * Resolves an ENS `.eth` name (including multi-label subdomains like `sub.name.eth`)
 * on Ethereum mainnet via the canonical ENS Registry (`0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e`)
 * and the configured Public Resolver's `addr(bytes32)`.
 *
 * Returns EIP-55 checksummed address if resolved to a non-zero address, or `null` if unregistered / zero.
 * Throws `EnsResolutionError` with code `'INVALID_NAME'` for malformed names or `'RPC_ERROR'` if RPC fails.
 */
export async function resolveEnsName(
  name: string,
  opts: ResolveEnsOptions = {}
): Promise<string | null> {
  const clean = name.trim().toLowerCase();
  if (!isValidEnsName(clean)) {
    throw new EnsResolutionError(
      name,
      'INVALID_NAME',
      `Invalid ENS name format: "${name.trim()}". Expected a valid .eth domain (e.g. vitalik.eth or sub.name.eth).`
    );
  }

  const nodeHex = ensNamehash(clean).slice(2);
  const rpcUrls =
    opts.rpcUrls?.length
      ? opts.rpcUrls
      : EVM_CHAINS.ethereum.rpcUrls?.length
      ? EVM_CHAINS.ethereum.rpcUrls
      : [EVM_CHAINS.ethereum.rpcUrl];
  const timeoutMs = opts.timeoutMs ?? 4500;
  const callRpc = opts.rpcCall ?? evmJsonRpcCall<string>;

  let resolverRes: { result?: string; error?: { message?: string; code?: number } };
  try {
    resolverRes = await callRpc(
      rpcUrls,
      'eth_call',
      [{ to: ENS_REGISTRY_ADDRESS, data: `0x${ENS_RESOLVER_SELECTOR}${nodeHex}` }, 'latest'],
      timeoutMs
    );
  } catch (err) {
    throw new EnsResolutionError(
      clean,
      'RPC_ERROR',
      `Ethereum mainnet RPC failed while querying ENS Registry for "${clean}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  if (resolverRes.error) return null;
  const resolverAddr = decodeAbiAddressWord(resolverRes.result);
  if (!resolverAddr || resolverAddr === ZERO_EVM_ADDRESS) {
    return null;
  }

  let addrRes: { result?: string; error?: { message?: string; code?: number } };
  try {
    addrRes = await callRpc(
      rpcUrls,
      'eth_call',
      [{ to: resolverAddr, data: `0x${ENS_ADDR_SELECTOR}${nodeHex}` }, 'latest'],
      timeoutMs
    );
  } catch (err) {
    throw new EnsResolutionError(
      clean,
      'RPC_ERROR',
      `Ethereum mainnet RPC failed while querying ENS Resolver (${resolverAddr}) for "${clean}": ${
        err instanceof Error ? err.message : String(err)
      }`
    );
  }

  if (addrRes.error) return null;
  const resolvedAddr = decodeAbiAddressWord(addrRes.result);
  if (!resolvedAddr || resolvedAddr === ZERO_EVM_ADDRESS) {
    return null;
  }

  return toChecksumEvmAddress(resolvedAddr);
}

export async function resolveEnsNameOrThrow(
  name: string,
  opts: ResolveEnsOptions = {}
): Promise<string> {
  const clean = name.trim().toLowerCase();
  const resolved = await resolveEnsName(clean, opts);
  if (!resolved) {
    throw new EnsResolutionError(
      clean,
      'UNRESOLVED',
      `ENS name "${clean}" does not resolve to a non-zero Ethereum mainnet address.`
    );
  }
  return resolved;
}

// =====================================================================
// 2. BITCOIN (Base58Check P2PKH/P2SH + BIP-173/350 Bech32/Bech32m)
// =====================================================================

export function validateBitcoinAddress(
  address: string
): AddressValidationResult<{ type: BitcoinAddressType; witnessVersion?: number }> {
  const clean = address.trim();
  if (!clean) return { valid: false, reason: 'Empty Bitcoin address.' };

  // SegWit v0 (Bech32) & Taproot v1 (Bech32m) on Bitcoin mainnet ("bc")
  if (/^bc1/i.test(clean)) {
    const decoded = decodeBech32Strict(clean);
    if (!decoded) {
      return { valid: false, reason: 'Invalid Bitcoin Bech32/Bech32m checksum, charset, or mixed case.' };
    }
    if (decoded.hrp !== 'bc') {
      return { valid: false, reason: `Unsupported Bitcoin Bech32 HRP "${decoded.hrp}" (expected "bc").` };
    }
    if (decoded.words.length < 1) {
      return { valid: false, reason: 'Missing Bitcoin witness version.' };
    }

    const witnessVersion = decoded.words[0];
    if (witnessVersion !== 0 && witnessVersion !== 1) {
      return {
        valid: false,
        reason: `Unsupported Bitcoin witness version ${witnessVersion} (only v0 SegWit and v1 Taproot are supported).`,
      };
    }

    // BIP-350: v0 MUST use Bech32; v1 MUST use Bech32m
    if (witnessVersion === 0 && decoded.encoding !== 'bech32') {
      return { valid: false, reason: 'Bitcoin SegWit v0 addresses must use Bech32 (not Bech32m).' };
    }
    if (witnessVersion === 1 && decoded.encoding !== 'bech32m') {
      return { valid: false, reason: 'Bitcoin Taproot v1 addresses must use Bech32m (not Bech32).' };
    }

    const program = convertBits(decoded.words.slice(1), 5, 8, false);
    if (!program) {
      return { valid: false, reason: 'Invalid Bitcoin witness program bit padding.' };
    }

    if (witnessVersion === 0) {
      if (program.length === 20) {
        return { valid: true, normalized: clean.toLowerCase(), meta: { type: 'p2wpkh', witnessVersion: 0 } };
      }
      if (program.length === 32) {
        return { valid: true, normalized: clean.toLowerCase(), meta: { type: 'p2wsh', witnessVersion: 0 } };
      }
      return {
        valid: false,
        reason: `Invalid Bitcoin SegWit v0 program length: ${program.length} bytes (expected 20 or 32).`,
      };
    }

    // witnessVersion === 1 (BIP-341 Taproot)
    if (program.length !== 32) {
      return {
        valid: false,
        reason: `Invalid Bitcoin Taproot v1 program length: ${program.length} bytes (expected 32).`,
      };
    }
    return { valid: true, normalized: clean.toLowerCase(), meta: { type: 'p2tr', witnessVersion: 1 } };
  }

  // Legacy Base58Check: P2PKH (0x00 -> "1...") or P2SH (0x05 -> "3...")
  if (clean[0] === '1' || clean[0] === '3') {
    const b58 = decodeBase58Check(clean);
    if (!b58) {
      return { valid: false, reason: 'Invalid Bitcoin Base58Check double-SHA256 checksum.' };
    }
    if (b58.rawPayload.length !== 21) {
      return {
        valid: false,
        reason: `Invalid Bitcoin Base58Check payload length: ${b58.rawPayload.length} bytes (expected 21).`,
      };
    }
    if (b58.version === 0x00) {
      return { valid: true, normalized: clean, meta: { type: 'p2pkh' } };
    }
    if (b58.version === 0x05) {
      return { valid: true, normalized: clean, meta: { type: 'p2sh' } };
    }
    return {
      valid: false,
      reason: `Unsupported Bitcoin Base58Check version byte 0x${b58.version.toString(16)}.`,
    };
  }

  return { valid: false, reason: 'Unrecognized Bitcoin mainnet address format.' };
}

// =====================================================================
// 3. TRON (Base58Check 0x41 + 42-char 41... Hex)
// =====================================================================

export function validateTronAddress(
  address: string
): AddressValidationResult<{ format: TronAddressFormat; base58: string; hex: string }> {
  const clean = address.trim();
  if (!clean) return { valid: false, reason: 'Empty Tron address.' };

  // 42-char hex format: 0x41 prefix byte without leading 0x -> "41" + 40 hex chars
  if (/^41[0-9a-fA-F]{40}$/.test(clean)) {
    const hex = clean.toLowerCase();
    const rawPayload = Buffer.from(hex, 'hex');
    const base58 = encodeBase58Check(rawPayload);
    return {
      valid: true,
      normalized: base58,
      meta: { format: 'hex', base58, hex },
    };
  }

  // Mainnet Base58Check ("T...", version 0x41, 21-byte payload + 4-byte double-SHA256 checksum)
  if (clean.startsWith('T')) {
    const b58 = decodeBase58Check(clean);
    if (!b58) {
      return { valid: false, reason: 'Invalid Tron Base58Check double-SHA256 checksum.' };
    }
    if (b58.rawPayload.length !== 21 || b58.version !== 0x41) {
      return {
        valid: false,
        reason: `Invalid Tron address version/length (expected 21 bytes with 0x41 version).`,
      };
    }
    const hex = Buffer.from(b58.rawPayload).toString('hex');
    return {
      valid: true,
      normalized: clean,
      meta: { format: 'base58check', base58: clean, hex },
    };
  }

  return { valid: false, reason: 'Expected Tron Base58Check (T...) or 42-char 41... hex address.' };
}

// =====================================================================
// 4. COSMOS (Strict Bech32 + Exact Supported HRP Mapping)
// =====================================================================

export function getCosmosChainForAddress(address: string): CosmosChainId | null {
  const res = validateCosmosAddress(address);
  return res.valid && res.meta ? res.meta.chain : null;
}

export function validateCosmosAddress(
  address: string
): AddressValidationResult<{ chain: CosmosChainId; hrp: string }> {
  const clean = address.trim();
  if (!clean) return { valid: false, reason: 'Empty Cosmos address.' };

  const decoded = decodeBech32Strict(clean);
  if (!decoded) {
    return { valid: false, reason: 'Invalid Cosmos Bech32 checksum, charset, or mixed case.' };
  }
  if (decoded.encoding !== 'bech32') {
    return { valid: false, reason: 'Cosmos addresses must use BIP-173 Bech32 (not Bech32m).' };
  }
  if (!Object.prototype.hasOwnProperty.call(COSMOS_HRP_TO_CHAIN, decoded.hrp)) {
    return {
      valid: false,
      reason: `Unsupported Cosmos HRP "${decoded.hrp}" (no fallback to cosmoshub).`,
    };
  }

  const payload = convertBits(decoded.words, 5, 8, false);
  if (!payload || (payload.length !== 20 && payload.length !== 32)) {
    return {
      valid: false,
      reason: `Invalid Cosmos address payload length (expected 20 or 32 bytes).`,
    };
  }

  const chain = COSMOS_HRP_TO_CHAIN[decoded.hrp];
  return {
    valid: true,
    normalized: clean.toLowerCase(),
    meta: { chain, hrp: decoded.hrp },
  };
}

export function validateCosmosAddressList(
  rawAddress: string
): AddressValidationResult<{ chains: CosmosChainId[]; addresses: string[] }> {
  const trimmed = rawAddress.trim();
  if (!trimmed) return { valid: false, reason: 'Empty Cosmos address list.' };

  const parts = trimmed.split(',').map((p) => p.trim());
  if (parts.some((p) => p.length === 0)) {
    return { valid: false, reason: 'Empty entry in comma-separated Cosmos address list.' };
  }

  const chains: CosmosChainId[] = [];
  const addresses: string[] = [];
  for (const part of parts) {
    const res = validateCosmosAddress(part);
    if (!res.valid || !res.meta || !res.normalized) {
      return { valid: false, reason: res.reason ?? 'Invalid Cosmos address in list.' };
    }
    chains.push(res.meta.chain);
    addresses.push(res.normalized);
  }

  return {
    valid: true,
    normalized: addresses.join(','),
    meta: { chains, addresses },
  };
}

// =====================================================================
// 5. TON (CRC16-XMODEM Friendly Base64/Base64URL + Mainnet Raw Format)
// =====================================================================

const TON_TAG_MAINNET_BOUNCEABLE = 0x11;
const TON_TAG_MAINNET_NON_BOUNCEABLE = 0x51;
const TON_TAG_TESTNET_FLAG = 0x80;

export function validateTonAddress(
  address: string
): AddressValidationResult<{ format: TonAddressFormat; workchain: -1 | 0; bounceable?: boolean }> {
  const clean = address.trim();
  if (!clean) return { valid: false, reason: 'Empty TON address.' };

  // Raw format: strictly -1:<64hex> (masterchain) or 0:<64hex> (basechain); rejects -0:
  if (clean.includes(':')) {
    if (!/^(-1|0):[0-9a-fA-F]{64}$/.test(clean)) {
      return {
        valid: false,
        reason: 'Invalid TON raw address (expected -1:<64hex> or 0:<64hex>; -0: is forbidden).',
      };
    }
    const workchain: -1 | 0 = clean.startsWith('-1:') ? -1 : 0;
    const hash = clean.slice(clean.indexOf(':') + 1).toLowerCase();
    return {
      valid: true,
      normalized: `${workchain}:${hash}`,
      meta: { format: 'raw', workchain },
    };
  }

  // Friendly format: 48 Base64 or Base64URL chars -> 36 bytes (tag + workchain + 32-byte hash + 2-byte CRC16-XMODEM)
  if (clean.length !== 48) {
    return { valid: false, reason: 'Invalid TON friendly address length (expected 48 characters).' };
  }
  let hasUrlSpecial = false;
  let hasStdSpecial = false;
  for (let i = 0; i < 48; i += 1) {
    const code = clean.charCodeAt(i);
    if (
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122) ||
      (code >= 48 && code <= 57)
    ) {
      continue;
    }
    if (code === 45 || code === 95) {
      hasUrlSpecial = true;
    } else if (code === 43 || code === 47) {
      hasStdSpecial = true;
    } else {
      return { valid: false, reason: 'Invalid TON Base64/Base64URL characters (do not mix variants).' };
    }
  }
  if (hasUrlSpecial && hasStdSpecial) {
    return { valid: false, reason: 'Invalid TON Base64/Base64URL characters (do not mix variants).' };
  }
  const isBase64Url = !hasStdSpecial;
  const buf = Buffer.from(clean, isBase64Url ? 'base64url' : 'base64');
  if (buf.length !== 36) {
    return { valid: false, reason: 'Decoded TON friendly address must be exactly 36 bytes.' };
  }

  const tag = buf[0];
  if ((tag & TON_TAG_TESTNET_FLAG) !== 0) {
    return { valid: false, reason: 'TON testnet addresses (0x80 flag, e.g. kQ/0Q) are rejected on mainnet.' };
  }
  if (tag !== TON_TAG_MAINNET_BOUNCEABLE && tag !== TON_TAG_MAINNET_NON_BOUNCEABLE) {
    return {
      valid: false,
      reason: `Unsupported TON address tag byte 0x${tag.toString(16)} (expected 0x11 or 0x51).`,
    };
  }

  const workchainSigned = buf.readInt8(1);
  if (workchainSigned !== 0 && workchainSigned !== -1) {
    return {
      valid: false,
      reason: `Unsupported TON workchain ${workchainSigned} (expected 0 or -1).`,
    };
  }

  const expectedCrc = crc16Xmodem(buf.subarray(0, 34));
  const actualCrc = (buf[34] << 8) | buf[35];
  if (expectedCrc !== actualCrc) {
    return {
      valid: false,
      reason: `Invalid TON CRC16-XMODEM checksum (expected 0x${expectedCrc.toString(16).padStart(4, '0')}, got 0x${actualCrc.toString(16).padStart(4, '0')}).`,
    };
  }

  return {
    valid: true,
    normalized: clean,
    meta: {
      format: isBase64Url ? 'friendly_base64url' : 'friendly_base64',
      workchain: workchainSigned,
      bounceable: tag === TON_TAG_MAINNET_BOUNCEABLE,
    },
  };
}

// =====================================================================
// 6. SUI & APTOS (Short & Full Move Addresses: 0x1 .. 0x + 64 hex)
// =====================================================================

export function normalizeMoveAddress(address: string): string | null {
  const clean = address.trim();
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(clean)) return null;
  return '0x' + clean.slice(2).toLowerCase().padStart(64, '0');
}

export function validateMoveAddress(
  address: string
): AddressValidationResult<{ isShort: boolean; hexLength: number }> {
  const clean = address.trim();
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(clean)) {
    return { valid: false, reason: 'Expected 0x followed by 1 to 64 hexadecimal characters.' };
  }
  const hex = clean.slice(2);
  return {
    valid: true,
    normalized: '0x' + hex.toLowerCase().padStart(64, '0'),
    meta: {
      isShort: hex.length < 64,
      hexLength: hex.length,
    },
  };
}

// =====================================================================
// UNIFIED CRYPTOGRAPHIC AUTO-DETECTION ACROSS ALL 7 FAMILIES
// =====================================================================

/**
 * Cryptographically detects and disambiguates a wallet address across all 7 families.
 *
 * Collision safeguards:
 * - Exact 40-hex `0x...` addresses are ALWAYS validated as EVM (with EIP-55 mixed-case check)
 *   so they never collide with Move short addresses even when `preferredFamily` is `'sui'`/`'aptos'`.
 * - Short Move addresses (`0x1`..`0x`+63 hex, excluding 40-hex) require `preferredFamily` to be
 *   `'sui'` or `'aptos'` so unhinted truncated hex strings never misdetect as Sui.
 * - Full 64-hex Move addresses (`0x`+64 hex) honor `preferredFamily` (`'sui'`/`'aptos'`);
 *   when unhinted, they default to `'sui'` and explicitly set `ambiguous: true` with
 *   `possibleFamilies: ['sui', 'aptos']`.
 * - Bitcoin, Tron, Cosmos, and TON all require valid cryptographic checksums (Base58Check
 *   double-SHA256, BIP-173/350 Bech32/Bech32m, CRC16-XMODEM), defeating Solana pubkey collisions.
 */
export function detectAddress(
  rawAddress: string,
  preferredFamily?: ChainFamily
): DetectedAddress | null {
  if (!rawAddress || typeof rawAddress !== 'string') return null;
  const addr = rawAddress.trim();
  const len = addr.length;
  if (len === 0) return null;

  const c0 = addr.charCodeAt(0);
  const c1 = len > 1 ? addr.charCodeAt(1) : 0;

  // 1-3. 0x... hex prefix (without '.' so ENS names like 0xfoobar.eth fall through to step 4)
  // -> EVM (40-hex) or Move (64-hex / short with preferredFamily)
  if (c0 === 48 && c1 === 120 && addr.indexOf('.') === -1) {
    if (len === 42) {
      const evm = validateEvmHexAddress(addr);
      if (!evm.valid || !evm.normalized) return null;
      return {
        family: 'evm',
        normalized: evm.normalized,
        ambiguous: false,
        possibleFamilies: ['evm'],
        isEns: false,
      };
    }
    if (len === 66) {
      for (let i = 2; i < 66; i += 1) {
        const code = addr.charCodeAt(i);
        if (code >= 128 || HEX_ASCII[code] < 0) return null;
      }
      const normalized = addr.toLowerCase();
      if (preferredFamily === 'aptos' || preferredFamily === 'sui') {
        return {
          family: preferredFamily,
          normalized,
          ambiguous: false,
          possibleFamilies: [preferredFamily],
        };
      }
      return {
        family: 'sui',
        normalized,
        ambiguous: true,
        possibleFamilies: ['sui', 'aptos'],
        disambiguationHint:
          '64-hex Move address is valid on both Sui and Aptos; specify preferredFamily ("sui" or "aptos") to disambiguate.',
      };
    }
    if (len >= 3 && len <= 65 && (preferredFamily === 'sui' || preferredFamily === 'aptos')) {
      const move = validateMoveAddress(addr);
      if (move.valid && move.normalized) {
        return {
          family: preferredFamily,
          normalized: move.normalized,
          ambiguous: false,
          possibleFamilies: [preferredFamily],
        };
      }
    }
    return null;
  }

  // 4. ENS .eth domain (fast suffix check before lowercasing/splitting)
  if (
    len >= 5 &&
    addr.charCodeAt(len - 4) === 46 && // '.'
    (addr.charCodeAt(len - 3) | 32) === 101 && // 'e'
    (addr.charCodeAt(len - 2) | 32) === 116 && // 't'
    (addr.charCodeAt(len - 1) | 32) === 104 && // 'h'
    isValidEnsName(addr)
  ) {
    return {
      family: 'evm',
      normalized: addr.toLowerCase(),
      ambiguous: false,
      possibleFamilies: ['evm'],
      isEns: true,
    };
  }

  // 5. TON raw (-1:... or 0:...) or friendly 48-char Base64/Base64URL (mainnet starts with 'E' or 'U')
  if (
    addr.indexOf(':') !== -1 ||
    (len === 48 && (c0 === 69 || c0 === 85))
  ) {
    const ton = validateTonAddress(addr);
    if (ton.valid && ton.normalized && ton.meta) {
      return {
        family: 'ton',
        normalized: ton.normalized,
        ambiguous: false,
        possibleFamilies: ['ton'],
        tonFormat: ton.meta.format,
      };
    }
  }

  // 6. Tron (Base58Check 'T...' or 42-char '41...' hex)
  if (c0 === 84 || (len === 42 && c0 === 52 && c1 === 49)) {
    const tron = validateTronAddress(addr);
    if (tron.valid && tron.normalized && tron.meta) {
      return {
        family: 'tron',
        normalized: tron.normalized,
        ambiguous: false,
        possibleFamilies: ['tron'],
        tronFormat: tron.meta.format,
      };
    }
  }

  // 7. Bitcoin (Base58Check '1...'/'3...' or BIP-173/350 Bech32/Bech32m 'bc1...'/'BC1...')
  if (
    c0 === 49 ||
    c0 === 51 ||
    (len >= 8 && (c0 | 32) === 98 && (c1 | 32) === 99 && addr.charCodeAt(2) === 49)
  ) {
    const btc = validateBitcoinAddress(addr);
    if (btc.valid && btc.normalized && btc.meta) {
      return {
        family: 'btc',
        normalized: btc.normalized,
        ambiguous: false,
        possibleFamilies: ['btc'],
        bitcoinType: btc.meta.type,
      };
    }
  }

  // 8. Cosmos Bech32 (single or comma-separated multi-chain Cosmos addresses)
  const cosmos = validateCosmosAddressList(addr);
  if (cosmos.valid && cosmos.normalized && cosmos.meta) {
    return {
      family: 'cosmos',
      normalized: cosmos.normalized,
      ambiguous: false,
      possibleFamilies: ['cosmos'],
      cosmosChain: cosmos.meta.chains[0],
      cosmosChains: cosmos.meta.chains,
    };
  }

  return null;
}

export function detectAddressFamilyStrict(
  rawAddress: string,
  preferredFamily?: ChainFamily
): ChainFamily | null {
  return detectAddress(rawAddress, preferredFamily)?.family ?? null;
}
