#!/usr/bin/env bash
# Deploy or upgrade the program on devnet with Agave CLI 4.0.0.
# CLI 3.1.10 cannot parse SBPF v3 ELFs, and devnet no longer accepts v0 deploys (docs/decisions.md).
set -euo pipefail
cd "$(dirname "$0")/.."
SOLANA=.toolchain/agave/solana-release/bin/solana
[[ -x $SOLANA ]] || { echo "Missing $SOLANA: extract the official Agave 4.0.0 release into .toolchain/agave"; exit 1; }
flags=$(python3 -c "import struct; b=open('target/deploy/stall_dash.so','rb').read(64); print(struct.unpack('<I', b[48:52])[0])")
[[ $flags == 3 ]] || { echo "target/deploy/stall_dash.so is SBPF v$flags, expected v3. Run: anchor build"; exit 1; }
"$SOLANA" --version
"$SOLANA" program deploy target/deploy/stall_dash.so \
  --program-id keys/program.json --keypair keys/deployer.json --upgrade-authority keys/deployer.json --url devnet
"$SOLANA" program close --buffers --keypair keys/deployer.json --url devnet || true
"$SOLANA" program show "$(solana-keygen pubkey keys/program.json)" --url devnet
