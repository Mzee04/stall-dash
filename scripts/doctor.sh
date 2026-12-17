#!/usr/bin/env bash
# Print the pinned toolchain versions this repo was built with.
set -euo pipefail
cd "$(dirname "$0")/.."
echo "rustc:   $(rustc --version)"
echo "solana:  $(solana --version)"
echo "anchor:  $(anchor --version) (Anchor.toml pins $(grep anchor_version Anchor.toml | cut -d'"' -f2))"
echo "node:    $(node --version)"
echo "program: $(grep stall_dash Anchor.toml | cut -d'"' -f2)"
