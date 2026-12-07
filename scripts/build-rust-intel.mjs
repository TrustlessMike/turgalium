import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CRATE_DIR = path.join(ROOT, 'rust', 'turgalium-intel');
const MANIFEST_PATH = path.join(CRATE_DIR, 'Cargo.toml');
const TARGET_WASM = path.join(
  CRATE_DIR,
  'target',
  'wasm32-unknown-unknown',
  'release',
  'turgalium_intel.wasm'
);
const SRC_WASM = path.join(ROOT, 'src', 'solana', 'turgalium_intel.wasm');
const DIST_WASM = path.join(ROOT, 'dist', 'src', 'solana', 'turgalium_intel.wasm');

const REQUIRED_EXPORTS = [
  'memory',
  'alloc',
  'dealloc',
  'wasm_last_len',
  'wasm_convert_rates',
  'wasm_classify_regime',
  'wasm_default_policy_state',
  'wasm_eval_and_rank',
  'wasm_self_improve',
  'wasm_policy_hash',
  'wasm_optimize_portfolio',
];

function buildAugmentedEnv() {
  const home = os.homedir();
  const extraPaths = [
    '/opt/homebrew/opt/rustup/bin',
    path.join(home, '.cargo', 'bin'),
  ].filter((p) => fs.existsSync(p));
  const currentPath = process.env.PATH || '';
  const remapFlag = `--remap-path-prefix=${ROOT}=/turgalium --remap-path-prefix=${home}=/home`;
  const rustflags = [process.env.RUSTFLAGS, remapFlag].filter(Boolean).join(' ');
  return {
    ...process.env,
    PATH: [...extraPaths, currentPath].filter(Boolean).join(path.delimiter),
    RUSTFLAGS: rustflags,
  };
}

function hasCargo(env) {
  try {
    execFileSync('cargo', ['--version'], { env, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function verifyWasmArtifact(wasmPath) {
  const bytes = fs.readFileSync(wasmPath);
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    throw new Error(`Invalid WASM magic header in ${wasmPath}`);
  }
  const mod = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length > 0) {
    throw new Error(
      `Expected standalone zero-import WASM, found imports: ${imports.map((i) => `${i.module}.${i.name}`).join(', ')}`
    );
  }
  const exportsList = new Set(WebAssembly.Module.exports(mod).map((e) => e.name));
  for (const req of REQUIRED_EXPORTS) {
    if (!exportsList.has(req)) {
      throw new Error(`Compiled WASM missing required export: ${req}`);
    }
  }
  const { instance } = await WebAssembly.instantiate(bytes, {});
  const exportsObj = instance.exports;
  const outPtr = exportsObj.wasm_default_policy_state();
  const outLen = exportsObj.wasm_last_len();
  if (!outPtr || outLen <= 0) {
    throw new Error('WASM smoke call wasm_default_policy_state returned empty output');
  }
  const slice = new Uint8Array(exportsObj.memory.buffer, outPtr, outLen).slice();
  exportsObj.dealloc(outPtr, outLen);
  const decoded = JSON.parse(new TextDecoder().decode(slice));
  if (!decoded.ok || decoded.state?.protocol_fee_bps !== 0) {
    throw new Error(`WASM smoke test invariant check failed: ${JSON.stringify(decoded)}`);
  }
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { byteLength: bytes.length, sha256, policyHash: decoded.state.policy_hash };
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const copyOnly = args.has('--copy-only');
  const allowPrebuilt = args.has('--allow-prebuilt') || copyOnly;
  const env = buildAugmentedEnv();

  let builtFromRust = false;
  if (!copyOnly && hasCargo(env)) {
    console.log('Building rust/turgalium-intel for wasm32-unknown-unknown (--release)...');
    execFileSync(
      'cargo',
      [
        'build',
        '--manifest-path',
        MANIFEST_PATH,
        '--target',
        'wasm32-unknown-unknown',
        '--release',
      ],
      { env, stdio: 'inherit', cwd: ROOT }
    );
    if (!fs.existsSync(TARGET_WASM)) {
      throw new Error(`Expected compiled WASM artifact at ${TARGET_WASM}`);
    }
    fs.mkdirSync(path.dirname(SRC_WASM), { recursive: true });
    fs.copyFileSync(TARGET_WASM, SRC_WASM);
    builtFromRust = true;
  } else if (allowPrebuilt && fs.existsSync(SRC_WASM)) {
    console.log('Using checked-in src/solana/turgalium_intel.wasm (--copy-only / prebuilt mode).');
  } else {
    throw new Error(
      'Rust cargo toolchain not found and --copy-only/--allow-prebuilt not specified. Install Rust + wasm32-unknown-unknown target.'
    );
  }

  fs.mkdirSync(path.dirname(DIST_WASM), { recursive: true });
  fs.copyFileSync(SRC_WASM, DIST_WASM);

  const info = await verifyWasmArtifact(SRC_WASM);
  const distInfo = await verifyWasmArtifact(DIST_WASM);
  if (info.sha256 !== distInfo.sha256) {
    throw new Error('Mismatch between src/solana/turgalium_intel.wasm and dist/src/solana/turgalium_intel.wasm');
  }

  console.log(
    `  ${builtFromRust ? 'compiled' : 'copied'} src/solana/turgalium_intel.wasm -> dist/src/solana/turgalium_intel.wasm (${(info.byteLength / 1024).toFixed(1)} KB, sha256=${info.sha256.slice(0, 16)}..., defaultPolicyHash=${info.policyHash.slice(0, 18)}...)`
  );
}

main().catch((err) => {
  console.error('[build-rust-intel] FAILED:', err instanceof Error ? err.message : err);
  process.exit(1);
});
