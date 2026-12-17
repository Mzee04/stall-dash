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
- **Build SBPF v3 (`anchor build`, Anchor's default) and deploy with Agave CLI 4.0.0** (`scripts/deploy.sh`).
  What happened on 17 Dec, in order:
  1. CLI 3.1.10 refused the v3 build before sending anything: "Detected sbpf_version required by the executable which are not enabled".
     Its `feature status` shows the old SBPF v3 feature (SIMD-0178/0179/0189) inactive.
  2. A v0 build (`--arch v0`) got past the CLI but devnet's loader rejected it on chain with the same message. Devnet no longer accepts v0 deploys.
  3. Rotfolio's live devnet program is SBPF v3 (ELF `e_flags` = 3) and was deployed with Agave CLI 4.0.0, so devnet does accept v3.
     CLI 3.1.10 cannot even parse a v3 ELF ("invalid file header"), even with `--skip-feature-verify`.
  4. Deploying the v3 build with Agave CLI 4.0.0 worked (program `8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG`,
     signature `2RwbMmoFcpvWsL27XufRgv83sGx68wnfx1wTFq3EoUhEXtChDXvgbUBs85VfqZoNFFVLEp5Cpf6XuBih685jP6j1`, rent 0.799 SOL).
  The two failed attempts left buffers; both were closed with `solana program close --buffers` and the SOL came back.
  The 4.0.0 CLI lives in `.toolchain/agave/` (git-ignored), extracted from the official Agave 4.0.0 release tarball. The Mac's global CLI stays 3.1.10.
- Fallback if devnet-us misbehaves: devnet-as or devnet-eu with SDK 0.18.2 and Anchor 1.0.2.

### Costs that shape the sponsor (from the ER "Fees, Commits, and Refunds" page, checked by MagicBlock on 19 Nov 2026)
- Normal ER transactions cost 0. A 0-SOL key can pay for them, so the session key needs no top-up.
- Each delegation session costs up to 3,000,000 lamports, taken from a deposit when the account is undelegated.
  Run and RunLog are two delegated accounts, so a shift costs the sponsor about 0.006 SOL plus rent.
- Without a delegated fee payer an account can commit 10 times; one `commit_and_undelegate` per shift is well inside that.
- The ER refuses to commit accounts over 10,240 bytes. RunLog (200 moves x 2 bytes) is far below that.
- ER `sendTransaction` does not simulate first. Without `skipPreflight` it returns the execution error, which suits the "Try to break it" panel.

### Session keys: option A chosen
- **Choice: A, the `session-keys` crate with `SessionTokenV2`** (`#[session_auth_or]` plus `#[derive(Session)]`), as in MagicBlock's
  official example. Option B (session pubkey and expiry on a base-layer PDA) also worked and stays as the fallback.
  A wins because it is MagicBlock's own session-key product (visible sponsor tech) and it passed every check below.
- Session token: gum program `KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5`, seeds
  `["session_token_v2", target_program, session_signer, authority]` (V1 uses "session_token"), max validity 7 days. `create_session_v2` needs the
  session key and the authority (burner) to sign; the fee payer can be the sponsor. The client builds this instruction by hand
  (`scripts/lib/session.ts`, from the crate source) instead of pulling in gum-sdk, which depends on the older `@coral-xyz/anchor` 0.30.
- Spike (`scripts/spike-session.ts`), two devnet runs on 17 Dec, logs in `traces/m0-spike-run1.log` and `traces/m0-spike-run2.log`:
  - the sponsor paid setup and the session token; burner and session key held 0 SOL throughout;
  - the run delegated to devnet-us (base owner became the Delegation Program);
  - session-signed ER moves passed with A and with B, the session key acting as the 0-SOL fee payer;
  - a stranger key was rejected on A (`InvalidToken`, 6001) and on B (`BadSession`, 6000), and both failed moves are recorded on the ER;
  - `commit_and_undelegate` from the session key returned the run to the program on base with the right counts (5/5 in run 1, 10/10 in run 2).
- Timing, run 2, 20 moves, from this Mac in Lagos to devnet-us: send to the ER's executed reply p50 241 ms, p95 374 ms;
  send to status "confirmed" (polled every 50 ms) p50 531 ms, p95 981 ms. Keep-alive RPC round-trip at the same time: devnet-us p50 265 ms,
  devnet-eu p50 186 ms, devnet-as connect timeout. Run 1 waited with web3.js `confirmTransaction` and measured p50 1,582 ms, so the
  game should time moves by the ER's reply, not by `confirmTransaction`.

### Devnet SOL
- The public faucet (api.devnet.solana.com) rate-limited on the first request. `solana airdrop` through
  https://rpc.magicblock.app/devnet gave 5 SOL to the deployer and 2 SOL to the sponsor, then also rate-limited.
