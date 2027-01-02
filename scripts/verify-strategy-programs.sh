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

if [[ "${1:-}" == --install-linux-tools ]]; then
  [[ "$(uname -s)-$(uname -m)" == Linux-x86_64 ]]
  download() {
    curl -fsSL --retry 3 --proto '=https' "https://github.com/anza-xyz/$1" -o "$tmp/$2"
    printf '%s  %s\n' "$3" "$tmp/$2" | sha256sum --check
  }
  download platform-tools/releases/download/v1.56/platform-tools-linux-x86_64.tar.bz2 sbf.tar.bz2 \
    afdad6e0672942b00d69fc51ebde0d182c9b9ed21e078357fcedb50f921dae2d
  download agave/releases/download/v4.4.2/solana-release-x86_64-unknown-linux-gnu.tar.bz2 agave.tar.bz2 \
    165d29fa81f8a0bce57c647124e38b3e0f1a03fedbb29c2d197df1a780467b1b
  export SBF_PLATFORM_TOOLS="$tmp/platform-tools"
  mkdir "$SBF_PLATFORM_TOOLS"
  tar -xjf "$tmp/sbf.tar.bz2" -C "$SBF_PLATFORM_TOOLS"
  tar -xjf "$tmp/agave.tar.bz2" -C "$tmp" solana-release/bin/solana-test-validator
  export PATH="$tmp/solana-release/bin:$PATH"
fi

solana-test-validator --version
export SBF_OUTPUT_DIR="$tmp/build"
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
