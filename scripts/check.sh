#!/usr/bin/env bash
# Format check, lints, tests and Wasm build. CI runs the same script.
set -euo pipefail
cd "$(dirname "$0")/.."

# Prefer the project-local CLI when it is there.
[ -d .tools/stellar-dl ] && export PATH="$PWD/.tools/stellar-dl:$PATH"
export CARGO_INCREMENTAL=0

cargo fmt --all --check
cargo test --workspace --locked
cargo clippy --workspace --all-targets --locked -- -D warnings
stellar contract build --locked
