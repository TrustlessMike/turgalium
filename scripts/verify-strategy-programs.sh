#!/usr/bin/env bash
# Rebuild both mainnet binaries, then run those bytes with local-only program IDs.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d /tmp/turgalium-validator.XXXXXXXX)
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" || true
  fi
  rm -rf -- "$tmp"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ "${1:-}" == --install-release-tools ]]; then
  [[ "$(uname -s)-$(uname -m)" == Darwin-arm64 ]] || {
    echo "The pinned release toolchain requires macOS on ARM64." >&2
    exit 1
  }
  download() {
    curl -fsSL --retry 3 --proto '=https' "https://github.com/anza-xyz/$1" -o "$tmp/$2"
    printf '%s  %s\n' "$3" "$tmp/$2" | shasum -a 256 --check
  }
  download platform-tools/releases/download/v1.56/platform-tools-osx-aarch64.tar.bz2 sbf.tar.bz2 \
    57cc5b6e7690cdff66fe9aae8f54a2bc2283fa766c207ddfb2cde1c2dd415eeb
  download agave/releases/download/v4.4.2/solana-release-aarch64-apple-darwin.tar.bz2 agave.tar.bz2 \
    19d06726f39244e372944b889dda66f04e78afed1bee909f0e717edea392e4f2
  export SBF_PLATFORM_TOOLS="$tmp/platform-tools"
  mkdir "$SBF_PLATFORM_TOOLS"
  tar -xjf "$tmp/sbf.tar.bz2" -C "$SBF_PLATFORM_TOOLS"
  tar -xjf "$tmp/agave.tar.bz2" -C "$tmp" solana-release/bin/solana-test-validator
  export PATH="$tmp/solana-release/bin:$PATH"
elif [[ $# != 0 ]]; then
  echo "Usage: bash scripts/verify-strategy-programs.sh [--install-release-tools]" >&2
  exit 2
fi

solana-test-validator --version
export SBF_OUTPUT_DIR="$tmp/build"
export CARGO_TARGET_DIR="$tmp/target"
bash scripts/build-strategy-programs.sh
node --import tsx --input-type=module <<'JS'
import { PROGRAM_HASHES } from './src/solana/strategy-programs.ts';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
for (const [name, key] of [['intel','guard'], ['vault','vault']]) {
  const bytes = readFileSync(process.env.SBF_OUTPUT_DIR + '/turgalium_' + name + '.so');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), PROGRAM_HASHES[key], name + ' binary drift');
}
JS
mkdir "$tmp/home"
HOME="$tmp/home" solana-test-validator --bind-address 127.0.0.1 --ledger "$tmp/ledger" \
  --rpc-port 18981 --faucet-port 18985 --gossip-port 18900 --dynamic-port-range 18902-18948 \
  --mint AgN1SnnCjpgChf3972w9WUk5S7gKEYYQyLtEh85wYuQx \
  --bpf-program G7fD54QmdBEyUEMSJcgFQWNzGxVpYKsvoimAsWwqN9Z9 "$tmp/build/turgalium_intel.so" \
  --bpf-program 8ix3BCZLdngAzDtUNTyD3S61mD5qLBRQbxnHNZcoUKfy "$tmp/build/turgalium_vault.so" \
  >"$tmp/validator.log" 2>&1 &
pid=$!
ready=false
for _ in {1..60}; do
  kill -0 "$pid" 2>/dev/null || break
  if curl --noproxy '*' -fs --max-time 2 http://127.0.0.1:18981/health | grep -qx ok; then
    ready=true
    break
  fi
  sleep 1
done
if [[ "$ready" != true ]] || ! kill -0 "$pid" 2>/dev/null; then
  tail -30 "$tmp/validator.log" >&2
  exit 1
fi
HOME="$tmp/home" node --import tsx scripts/test-strategy-validator.ts
kill -0 "$pid"
