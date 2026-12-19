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
# Grow the program account first when the new build is bigger: the loader
# refuses extensions under 10,240 bytes, which `program deploy` would ask for.
PROGRAM_ID=$(solana-keygen pubkey keys/program.json)
have=$("$SOLANA" program show "$PROGRAM_ID" --url devnet | awk '/Data Length/ {print $3}')
need=$(stat -f%z target/deploy/stall_dash.so 2>/dev/null || stat -c%s target/deploy/stall_dash.so)
if (( need > have )); then
  extra=$(( need - have < 32768 ? 32768 : need - have + 8192 ))
  echo "Extending program data by $extra bytes ($have -> $((have + extra)))"
  "$SOLANA" program extend "$PROGRAM_ID" "$extra" --keypair keys/deployer.json --url devnet
fi
"$SOLANA" program deploy target/deploy/stall_dash.so \
  --program-id keys/program.json --keypair keys/deployer.json --upgrade-authority keys/deployer.json --url devnet
"$SOLANA" program close --buffers --keypair keys/deployer.json --url devnet || true
"$SOLANA" program show "$(solana-keygen pubkey keys/program.json)" --url devnet
