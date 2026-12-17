# Build decisions

Short log of choices made while building, with where each fact came from.

## M0, Thu 17 Dec 2026

### ER validator and versions
- **devnet-us** (`MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd`, https://devnet-us.magicblock.app), public ER, no TEE.
  `getVersion` on 17 Dec returned validator core 2.1.3.
- **ephemeral-rollups-sdk 0.20.1** (Rust and npm). The ER docs say: "SDK `0.20.x` reads only 2.0 commit logs, so use it only with devnet-us."
- **Anchor 1.2.2** (CLI and `anchor-lang`/`anchor-spl` 1.2.2), not Rotfolio's 1.0.2. The ER quickstart says the 0.20.x line "needs `anchor-lang` 1.2.2 or later",
  and crates.io lists `anchor-lang ^1.2.2` as the SDK's requirement. This is the one place the brief (which listed Rotfolio's 1.0.2 pins for reference) and the docs differ.
- **session-keys 3.1.1** accepts `anchor-lang >=0.28, <2.0`, so it builds with 1.2.2.
- Rust 1.99.1 (`rust-toolchain.toml`), Solana CLI 3.1.10, Node 20+.
- The Mac's global `avm` default stays at 1.1.2; `Anchor.toml` pins 1.2.2 for this repo.
- Fallback if devnet-us misbehaves: devnet-as or devnet-eu with SDK 0.18.2 and Anchor 1.0.2.

### Costs that shape the sponsor (from the ER "Fees, Commits, and Refunds" page, checked by MagicBlock on 19 Nov 2026)
- Normal ER transactions cost 0. A 0-SOL key can pay for them, so the session key needs no top-up.
- Each delegation session costs up to 3,000,000 lamports, taken from a deposit when the account is undelegated.
  Run and RunLog are two delegated accounts, so a shift costs the sponsor about 0.006 SOL plus rent.
- Without a delegated fee payer an account can commit 10 times; one `commit_and_undelegate` per shift is well inside that.
- The ER refuses to commit accounts over 10,240 bytes. RunLog (200 moves x 2 bytes) is far below that.
- ER `sendTransaction` does not simulate first. Without `skipPreflight` it returns the execution error, which suits the "Try to break it" panel.

### Session keys (spike result below)
- Session token: `SessionTokenV2` from the gum program `KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5`, seeds
  `["session_token", target_program, session_signer, authority]`, max validity 7 days. `create_session_v2` needs the
  session key and the authority (burner) to sign; the fee payer can be the sponsor.

### Devnet SOL
- The public faucet (api.devnet.solana.com) rate-limited on the first request. `solana airdrop` through
  https://rpc.magicblock.app/devnet gave 5 SOL to the deployer and 2 SOL to the sponsor, then also rate-limited.
