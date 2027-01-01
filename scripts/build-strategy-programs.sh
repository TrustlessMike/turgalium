#!/bin/bash
# Build only bytecode. Never create signing keys or store them in the build directory.
set -euo pipefail
cd "$(dirname "$0")/.."
tools="${SBF_PLATFORM_TOOLS:-$HOME/.cache/solana/v1.56/platform-tools}"
output="${SBF_OUTPUT_DIR:-$PWD/programs/target/deploy}"
export PATH="$tools/rust/bin:$tools/llvm/bin:$PATH"
export RUSTC="$tools/rust/bin/rustc" CC="$tools/llvm/bin/clang" AR="$tools/llvm/bin/llvm-ar"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/programs/target}"
export CARGO_TARGET_SBPFV3_SOLANA_SOLANA_RUSTFLAGS="-C link-arg=-z -C link-arg=notext -C panic=abort --remap-path-prefix=$PWD=/src --remap-path-prefix=$HOME/.cargo=/cargo --remap-path-prefix=$HOME=/home"
mkdir -p "$output"
for name in intel vault; do
  "$tools/rust/bin/cargo" build --manifest-path "programs/turgalium-$name/Cargo.toml" \
      --locked --target sbpfv3-solana-solana --release
  file="turgalium_$name.so"
  "$tools/llvm/bin/llvm-objcopy" --strip-all "$CARGO_TARGET_DIR/sbpfv3-solana-solana/release/$file" "$output/$file"
  if LC_ALL=C grep -aFq "$HOME" "$output/$file"; then echo "Unexpected host path in $file" >&2; exit 1; fi
  wc -c "$output/$file"
  shasum -a 256 "$output/$file"
done
