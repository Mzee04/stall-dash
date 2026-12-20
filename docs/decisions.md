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
- Spike (`scripts/spike-session.ts` and the spike program, both as of commit `e0ec404`; M1 replaced them), two devnet runs on 17 Dec, logs in `traces/m0-spike-run1.log` and `traces/m0-spike-run2.log`:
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

## M1, Thu 17 Dec 2026 (evening, started on request)

### Program layout
`programs/stall-dash/src/`: `lib.rs` (instructions), `contexts.rs`, `vrf.rs` (request and callback contexts), `state.rs` (accounts),
`market.rs` (prices, demand, crowd from the seed), `game.rs` (move rules), `log.rs` (2-byte move log), `errors.rs`.
`shared/game.ts` is the same market and rules in TypeScript for scripts and the web app; `scripts/e2e.ts` checks it against the chain.

### Choices
- **Days are UTC**, written yyyymmdd (`20261218`). A Day can be created for today or tomorrow only; a Run only for today. The day rolls at 01:00 WAT.
- **The market comes from the 32-byte seed only**: prices `2 + (seed[i] mod 7)` (brief), demand weight per dish `1 + (seed[6+d] mod 9)`,
  crowd size `40 + (seed[12] mod 21)` customers, and each customer's dish drawn by weight from a splitmix64 stream keyed by `seed[16..24]`.
  Everyone on a day gets the same prices and the same queue of customers. A skip uses up a customer, so the crowd is a real limit.
- **Plates are bitmasks.** Adding an ingredient takes it from stock at once; a serve needs the plate to equal the ticket's recipe exactly;
  bin throws the plate away (stock is lost).
- **Every move carries `seq`** (the run's move count before the move) and the program requires `seq == move_count`. Moves therefore apply in
  the player's order, and two identical taps are still two different transactions (otherwise the second could be dropped as a duplicate
  when both use the same blockhash).
- **Move log time comes from ER slots, not the client.** Each move stores the slot gap since the previous move, converted to 1/10 s at
  10 ms per slot. Measured on 17 Dec: devnet-us advanced 9.9 to 10.1 ms per slot over 5 samples of 2.6 to 2.9 s (`getSlot`), and its block
  time matched the wall clock. The 60 s limit itself is checked with the ER clock's unix time in whole seconds (brief section 12).
- **The log holds 200 moves** (brief). A move past 200 is rejected (`LogFull`), so the log can always replay the run.
- **VRF**: request from Solana with `DEFAULT_QUEUE`; the day number goes in `callback_args`; the callback (`#[vrf_callback]`, scoped VRF
  identity signer) ignores a day that is already seeded or was never requested. Retry after 600 s, at most 4 requests (1 + 3 retries).
- **Fallback**: allowed 120 s after the last VRF request (or after the day was created, if nobody requested). It reuses the latest earlier
  VRF day that Config remembers (a ring of 8), or the fixed published seed `STALL-DASH-FIXED-FALLBACK-SEED-1` (32 ASCII bytes) if there is none.
  The Day records `seed_source` (1 VRF, 2 fallback) and `fallback_from`, and each Run copies `seed_source`, so fallback runs stay apart.
- **Settle** is allowed 60 s after open (ER clock), or 600 s after creation for a run that was never opened. Profit is always
  revenue - stock cost. Settle writes the account before calling `commit_and_undelegate` (`exit` first, as MagicBlock's counter example does).
- **Delegation** needs the player's signature and a fresh run (phase Buying, no moves), so nobody can re-delegate a finished run and block its
  base-layer finish.
- **Game errors start at 7000** (`#[error_code(offset = 7000)]`), so they never share a code with the session-keys errors (6000 to 6003).
- **Admin** is the deployer key (hard-coded in `contexts.rs`), so nobody can front-run `init_config`.
- **STALL mint** is created in `init_config` now (PDA `["mint"]`, 0 decimals, mint authority = Config PDA) so the Config layout is final;
  minting starts in M3.
- **`opt-level = "s"`**: the program went from 310,192 bytes (spike) to 486,064 bytes at `opt-level` 3 and 429,800 bytes at `"s"`.
  An upgrade must hold the whole new program in a buffer while the program account grows, and the faucets were rate-limited, so the
  smaller build was the one that fit the deployer's 4.19 SOL. Upgrade signature
  `33pqXwDQAgtus7U6pvp7Avk2N3aoDTDyDbN62uh4JLDWueN5kYFuCnACiu3MV5EugCpXKKC2wPa9AmgoeX4vZ2jn`; the deployer went from 4.196 to 3.885 SOL
  and the program data account now holds 1.107 SOL.

### M1 devnet evidence (17 Dec, 21:31 to 21:45 UTC)
`scripts/e2e.ts` played full shifts on devnet. Logs: `traces/m1-e2e-run1.log`, `m1-e2e-run2.log`, `m1-e2e-run3.log` (all passed).
Two attempts in between died on this Mac's connection to devnet-us (`fetch failed` from the RPC, no program error); their logs are kept
as `m1-e2e-run2-network-error.log` and `m1-e2e-run2b-network-error.log`. After them the script retries polls through RPC errors, and the ER
sender checks the signature's status and resends the same signed transaction when a send gets no reply.
The two runs those attempts left on the ER were closed with `scripts/settle-run.ts` (`traces/m1-settle-stranded-runs.log`): one opened run
after its 60 s, and one never-opened run through the 600 s abandon rule.

Run 1 signatures (Explorer links in the log):
- `init_config` + STALL mint: `yLKsEmSrofFE2GEK9TzGC98tZHsjNWxAtn1VLx2HSQVmRkZ1f3vRFqoZ4TBELVJcj8AuNcTHELCBn6vnQ2qMkcA`
  (Config `6SMFewfHf2Xa6SqHWT2K7axZ42oATj9XqLttzrSmQ2Ui`, mint `FyCNPYxVWNJqXe4Tt6iyjc2sQnLZmbC2bb3ozZViL8m3`)
- VRF request (day 20261217): `4bvF43nNqF1V3PNNua7a56QBUMsRjTeZrb2AkqwPuWb6MVyDQ99FgsR1NtbpLysQSY5JEeBzmpy5a6wzqUPjK391`
- VRF callback `seed_day`, 1.1 s later: `2t6thKX264sKQwmsBeqyX4EZNfLgpmco9coF2LQsvGucwCtsvNThcfRSH7vm1192qB9GTxxzHUbojU4N9Zea9LgT`
- setup (session token + Stall + Run + RunLog): `2RgZNGaCuyCAxn7hUKuXLGA2jcdwTkYq8fP4Sv7vihX5nN2JJwrZEfQhqpUg4nBdTV3bwk4YznfNxdGeq7vz8Kvs`
- delegate Run + RunLog: `2gGG1TkbGpTwGn7ga3TM9MAukkeBmCrSeXWtfbZ1haScTfUdsfunGUiMfMNTHuFoEbebQXwRbaoKUi6SAo3hRxpn`
- `open_stall` (ER): `2DCED2BmScZYvM8TwTcCatdNAxHyas6N1uqLufWmrrMrYtQZjCz1PQWS9v8epiXpJpoujh3oPCvj24uCFapR6ekk`
- `settle` (ER): `34Qx2i4x33cfV6DBguoVKHAqaiXCEf1zwHiWGaLDGNcWHajLEUhiQUL7rXEUBr2dCqSJixUDyTeg3LudQ7zakPsr`
- commit on Solana: `Dv2Nc86sdrBgMqN8QTLM13dVuapMzHY9MagvaqiguAnDZ4iiBJ6fEbSg5UWeCX2anQD8QYRBT2mvd5XBMELMg1U`

What every passing run showed: the market derived by `shared/game.ts` equals the program's; Run and RunLog owned by the Delegation
Program after delegation; 104 accepted ER moves (37 buys, open, 66 serving moves); five deliberate bad moves rejected and recorded on the ER
(`OverBudget` 7013, `ShiftNotOver` 7016, `NotYourRun` 7027, `WrongPlate` 7022, `ShiftOver` 7015); the committed Run on Solana has
revenue 126, stock cost 100, profit 26; and replaying the committed 104-move log in TypeScript gives the same result. All three runs played
the same day with the same scripted player, so the same result is expected.

| Run | ER reply p50 / p95 (n=104) | Run back on Solana after settle |
|---|---|---|
| 1 | 355 / 1,931 ms | 9.3 s |
| 2 | 392 / 1,982 ms | 4.3 s |
| 3 | 255 / 756 ms | 16.9 s |

Times are send to the ER's executed reply, from this Mac in Lagos to devnet-us, one move at a time (the browser will pipeline moves).
The log's slot-based gaps for run 1 add up to 79.4 s for about 22 s of buying plus the 57 s of serving, which agrees with 10 ms slots.

Costs: the sponsor went from 1.9906 to 1.9405 SOL over five setups (one also created the Day and paid the VRF request), about 0.0094 SOL
per shift for rent of Stall, Run, RunLog and the session token plus delegation. At that rate 1.94 SOL covers about 200 shifts.
`init_config` cost the deployer 0.0014 SOL.

## M2, Thu 17 to Fri 18 Dec 2026 (web UI, sponsor, deploy prep)

Browser stack: Vite 8 + React 19 in `app/`, no Anchor in the bundle. `shared/codec.ts` builds instructions and decodes
accounts straight from the IDL; `tests/codec.test.ts` checks it against Anchor's own coder byte for byte (13 checks).
The burner key and session key live in localStorage and hold 0 SOL. `api/setup.ts` (Vercel function) checks the burner's
ed25519 signature over `player, session, time` (within 120 s), rate-limits per IP (best effort), caps shifts per player
(40) and per day (300) from chain state, refuses below 0.15 SOL, honours `paused`, and returns one sponsor-signed setup
transaction (953 bytes): register session key, create Stall/Run/RunLog, delegate both to the ER. The browser adds its two
signatures and sends it. `api/day.ts` is the daily cron (VRF request, or the fallback after 2 minutes).

**Move pipeline (measured, `traces/m2-pipeline-bench.log` and browser runs).** From Lagos the round trip to devnet-us is
about 350 to 400 ms and ER execution adds almost nothing. With preflight on, a move sent before the previous one landed
fails BadSequence (19 of 20 in a burst), because preflight checks it against the old state. With `skipPreflight`:
all at once over HTTP/2 arrive out of order (16 of 20 failed); 15 ms apart, 7 of 20 failed; 40 ms apart, 0 of 20 failed
and 20 moves took 1.4 s instead of about 14 s sent one by one. The app sends each tap at once, at least 50 ms after the
previous send, resends in order on BadSequence, takes the Run's `move_count` as the truth (moves apply strictly in order),
and rolls the screen back to the ER state on any other rejection. Confirmation = the ER's WebSocket push (or a status
check 250 ms after the ER replied), timed in the browser. The socket is opened at page load because it takes about 2 s
to connect; before that fix the first moves after a reload showed about 2.5 s, after it 224 to 450 ms.
ER blockhashes stayed valid for at least 45 s, so the app refreshes its cached one every 5 s.

**Crowd 40-60 changed to 201-255.** `scripts/simulate-balance.ts` (1,000 simulated days, Suggested basket, greedy bot):
with 40-60 customers every shift ran out of customers before 60 s (median 33 s at 2 taps/s, 17 s at 4 taps/s).
A shift has at most 200 moves (brief), so at most 3 + 199 customers can be drawn: 201-255 can never run dry.
After the change no simulated shift ran out of customers; at 2 taps/s every shift reached the 60 s bell (151 moves median);
at 3 taps/s 89% hit the 200-move log first (median 56 s), at 4 taps/s all did (median 42 s). Suggested basket profit:
p10 -34, p50 0 to 1, p90 58 to 60; about half of shifts profitable. Program upgraded on devnet:
`42aSgGPEkHkrty2V52P7JM7J3xURVZ37nWuCw1HuJnyXJdYMzX2iK6rZnJQwu36HFnTiDM4xA28gWNZha6zjiGM3`. Day 20261218 is the first
day with the new crowd (255, VRF seed on the first request). Older runs keep their own stored crowd, so replays are unchanged.

**Browser checks (local dev server + local sponsor API, devnet).**
- Full shift by a human-pace bot: 104 moves, 0 rejections, profit 26, median confirmation 294 ms, p95 771 ms;
  `scripts/check-run.ts` replay matches (run AG6qdV4kj9JuR5WbxUA4r4gncGGnzSXjjoRzxrjnyLeT).
- Reload mid-shift: same run, plate and timer (from the chain's `opened_at`); replay of that run matches.
- Settle race: a second key settled first; the page's own settle was refused, it waited for the commit and showed the bell.
- Cleared storage: new burner, nonce 0, stall ready 2.1 s after reload, no console errors.
- Sponsor down: "The stall sponsor is not answering..." with Try again, after about 6 s of retries.
- Production build: 177 kB JS gzipped; first contentful paint 212 ms served from localhost (the real number needs the live URL).
- Leftover test run 3ksEN6Wtj84Q9mkCLBk9mJzrWE7VUnjqd9FeciGsNGfR settled by the crank (`traces/m2-settle-leftover-run.log`).

Vercel: project `stall-dash` created and linked by the CLI. Git auto-deploy is not connected (the Vercel account has no
GitHub login connection), so deploys are `npx vercel deploy --prod`. `.vercelignore` keeps `keys/` and `.env*` out of uploads.

**Move log stays at 200 moves (decided 18 Dec 2026).** As the brief says. The simulation shows fast players (3+ taps/s)
can fill it before the 60 s bell; the app then says "That's the 200-move limit for one shift. The bell rings at 60 s."

**Live deploy, Sat 19 Dec 2026: https://stall-dash.vercel.app** (Vercel project `stall-dash`, deployed with `npx vercel deploy --prod`).
Fixes needed on Vercel: Node pinned to 24.x; install with `npm install` (Vercel's npm rejected the lockfile under `npm ci`
over the optional `ws` add-ons); `uuid` pinned to 11.1.1 for `rpc-websockets` (npm `overrides`), because its uuid 14 is
ESM-only and Vercel's function loader cannot `require()` ESM (both functions crashed at load; reproduced locally with
`node --no-experimental-require-module`). The sponsor now re-reads today's Day when two first-of-day setups race
(one got "account already in use", system error 0, at 09:44 UTC).

Live checks (from Lagos):
- Guards: `/api/day` without the cron secret 401; `GET /api/setup` 405; forged burner signature 401.
- Sponsor round trip (`scripts/api-smoke.ts https://stall-dash.vercel.app --settle`, `traces/m2-live-api-smoke.log`):
  setup answered in 2.7 s, run on the ER 9.0 s after the first call, open, settle, commit all OK.
- Fresh browser (no prior storage, no wallet provider): first contentful paint 2.77 s (HTML 1.2 s, 173 kB JS);
  a new visitor with cached assets was playable (stall ready) 3.8 s after navigation start. The app's browser pane
  was hidden during this load, so treat the paint time as rough. curl from the same network, three runs: HTML first
  byte 0.54-0.63 s, the 177 kB JS bundle in 1.3-2.0 s. Most of first paint is the JS download from Lagos.
- Full shift on the live URL (desktop size, DOM-click bot at about 2 taps/s): 144 moves, median confirmation 293 ms,
  profit -18; replay matches; serving moves span 60.2 s (`traces/m2-live-shift-check.log`, run HBYPMv23hwQRRX83aDfuE2NDym1RqCgKByKLvyp7psKG).
- Phone size, Android Chrome emulation (375x812, touch): buying and the first serve by real taps, rest by the DOM bot:
  61 moves, median 272 ms, profit -20; replay matches, 60.5 s of serving (`traces/m2-live-android-shift-check.log`).
- Not done: real iPhone Safari (no Xcode on this Mac for the iOS Simulator) and a real Android phone.
- Seen, not yet explained: right after production deploys, two page loads from Vercel's sfo1 edge call `/api/setup`
  within a second of each other (09:41:26 UTC, a Day-creation race at 09:44:06, and two runs at about 09:49:
  5tVFmf8nFTURc3dWarsdp4BtiSNUBywQ5zCZtrB4n5wH, HB7c3o5J8aDxjBM7SVQ66UgmSVtJ8fArXXiDygPdkGGf, left delegated with
  0 moves). Not my test burners. Likely an automated page load after each deploy (unconfirmed); each costs the sponsor
  a run. `scripts/list-runs.ts` lists a day's runs.

## M3: market layer finish (Sat 19 Dec 2026)

- **`verify_run`** (base layer, anyone can send it; the sponsor does after each shift via `/api/finish`, and
  `scripts/finish-run.ts` is the crank): replays the packed move log on the Day's seed with the same rules as the ER
  moves, then mints max(profit, 0) STALL (mint authority = Config PDA), updates the Stall (lifetime and best profit,
  shifts) and the day's top-20 Board. Once per run. `check_run` is the same replay, read-only, used by "Re-check this run"
  as a free simulation.
- **Replay clock:** the ER clock (whole seconds) enforces 60 s. The replay also checks the serving span from the log's
  slot times with 3 s of slack, because ER slots run about 1% over the nominal 10 ms (60.2 s and 60.5 s spans measured).
- **Pace flag (heuristic, not proof):** a run with 20+ serving moves is flagged when the middle half of its move gaps
  sits within 0.1 s, or the median gap is 0.1 s or less. Calibrated only on our own bot runs so far
  (`scripts/pace-stats.ts`: DOM bot 0.4-0.5 s even gaps flagged; scripted e2e runs with uneven gaps not). Retune with M4
  players. Flagged runs rank below normal-pace runs; they still mint.
- **Board stack bug:** a `[BoardEntry; 20]` array put a 5,376-byte frame on the 4 KB SBPF stack. `anchor build` prints it
  as "Error: ... overflows the maximum allowed frame space" but still succeeds; on devnet the corrupted frame made the
  board's signer seeds invalid ("Could not create program address with signer seeds"). Entries are now a `Vec` (heap).
  Check every build for "overflows".
- **Upgrades:** 3pyx1XSntGHKoyDYuHBFWEX1GhgYUGLpCavfXQz1yeDRmWNWDRa1Sfbyjk4JgGkEhCzfFKtgX15XjTJsLNWqrumx and
  5vAnLcJg6UKHbCtXEhL9uk3YHXNUMW1bonG2HkXd34pZT916Uy59KUoAgSRLDaHUBPSjbyvSfN6z5LDzLThvVoDe (`traces/m3-program-upgrade*.log`).
  The loader refuses extensions under 10,240 bytes, so `deploy.sh` now extends first (by 32,768 bytes: 518,416 ->
  551,184). Measured after M3: deployer 3.6447 SOL, sponsor 1.7031 SOL. Stall gained `best_profit` and feedback fields inside its reserved bytes (size unchanged, 151).
- **Devnet evidence:** every settled run from 17-19 Dec verified, all replays matched: 19 runs (Board accounts: 10 on
  17 Dec, 3 on 18 Dec, 6 on 19 Dec); 4 profitable runs minted 26 STALL each; STALL supply 104 (`getTokenSupply`) (`traces/m3-finish-backfill.log`, `traces/m3-live-finish.log`). Live `/api/finish`
  verified run Cef6NRi1 through the Vercel sponsor.
- **Try to break it (live):** over-budget buy 7013, serve before opening 7010, stranger's key 7027, forged run account
  3002 (simulated), serve after the bell 7015 (`traces/m3-live-try-to-break-it.log`). The run is unchanged after each.
- **Send / Upgrade / nickname:** the sponsor builds the transaction and signs only as fee payer; the burner signs. Nickname
  set live in local dev ("ClaudeTest" on today's board). Upgrade with 0 shares refused by the program (7032
  NotEnoughShares); Send with 0 refused by the sponsor. **A successful Send and Upgrade is not tested yet:** no browser
  key holds STALL (the four minted balances belong to e2e burners that were not saved).
- **Open: today's market cannot make a profit.** Day 20261219 prices are 7,6,8,5,8,8; at those prices every dish's
  ingredients cost as much as or more than its menu price (best margin 0: Tea and Skewer plate). The brief's target is
  30-80 profit for a good basket. Needs a tuning decision (price range or menu prices) and a program upgrade.

## M4: wider price gap (Sat 19 Dec 2026, 23:40 WAT)

- **Problem:** with the brief's starting rule (`2 + seed mod 7`, 2-8 coins) and its menu, day 20261219 drew prices
  7,6,8,5,8,8 and no dish sold above its ingredient cost. Over 1,000 simulated days the Suggested basket made a profit on
  only 49.9% of days, median 0 (`npx ts-node -T scripts/tune-market.ts`, `traces/m4-tune-market.log`).
- **Decision (user, 19 Dec):** widen the gap between menu and wholesale prices. Section 5 of the brief calls these
  starting values to tune and record. Only the price range changed: **`price_i = 3 + (seed byte mod 3)`, 3-5 coins.**
  The menu is unchanged, so every run already verified still replays.
- **Guarantee:** on every one of the 3^6 possible price draws, Tea at worst breaks even and every other dish keeps 2 or
  more coins of margin (unit test `every_possible_day_has_profitable_dishes`). No day can lose money on every dish.
- **Simulated balance at 2 taps/s, 1,000 days (simulation seeds, not VRF):** thoughtful basket (whole recipe sets for
  dishes above cost, in proportion to demand) min 8, p10 34, p50 54, p90 77, profitable 100%, inside 30-80 on 88.7% of
  days; Suggested basket p50 40, profitable 98.7%; careless (equal units of everything) p50 31, loses on 1.1% of days.
  Ranges tried: 2-8, 2-6, 2-5, 3-5, 2-4, 1-4; 2-5 and below overshoot 80 (p50 79 to 149), 2-6 and above can lose.
- **Versioning:** each Day stores its prices and now a `price_rule` byte (taken from its reserved bytes; account size
  unchanged). Days to 20261219 read rule 0 and keep their 2-8 prices; days seeded after the upgrade read rule 1. The
  Verify panel names the rule, and `scripts/e2e.ts` re-derives prices with the day's own rule.
- **Upgrade:** 4uCET55wPVp667gkoHW24XSJg3SMxMtbc6ACeFNsAoPBgnqsnNNEgZjsk6sJ2UkSu7JWbMj5j9CTSKQ3EtRfCvKo
  (`traces/m4-program-upgrade-price-rule.log`). After it, `check_run` on an old run (CyJ1vUxq, day 20261219) still says
  "Replay OK" and days 17-19 Dec re-derive their stored prices under rule 0. Today (19 Dec) keeps its unprofitable
  market; the first rule-1 day is 20261220, seeded by the 00:02 UTC cron or the first visitor.
- Upgrades with a bigger program need an extend first; the loader then trims ProgramData back to the new size and refunds
  the extra rent (deployer 3.6447 -> 3.6404 SOL for this upgrade).

## M4: first day under the new prices, Send, Upgrade, feedback (Sun 20 Dec 2026, morning)

- **Day 20261220** was seeded by VRF under price rule 1 (request
  gynieXv6fCrKZs3row5p1p5RkZy1b7j6afbB1U7MtYGJRvzpZSqSecWdFj1QfycvfDq6P6pyibYXiy1Ctrj6MqH, callback
  VgNBJFbrjmnkLpjk2SAKV5AcYSciNUFByadkaKG2QWCGQ1rBtm7ZM9C8RTHDmHjYDxUo3zLcJJmX5DEtm3ehsHF). Prices 4,3,3,5,5,4; margins
  Tea 0, Rice bowl 3, Noodle bowl 5, Skewer plate 8, Chili noodles 9, Night-market combo 10 (`scripts/day-basket.ts`).
- **Two shifts by our in-page test bot** (thoughtful basket from `scripts/day-basket.ts`, bought with the + buttons, then
  serving at uneven 0.35-0.9 s gaps and waving on Tea): live site run 5kEyNb1ZYGLjLXGeB3xNcZLExErQL843J4t1b4fxeqRW, 89
  moves, profit +72, median confirmation 1,107 ms, minted line 34.0 s after the bell, not pace flagged (median gap 6
  tenths); local build run FzJj2DW6MQ9sEQhxLAhmYRX9SPsCgB73f2eQ8nQL59WR, 123 moves, +72, 563 ms, 22.9 s. Same basket
  and same day, so the same 9 dishes. Confirmations were slower than on 18 Dec (293 ms live); the time to mint is
  mostly the commit back to Solana.
- **Send, Upgrade, feedback** through the Your stall panel and the bell card, from the local build (token moves only
  from a local development host; same devnet program and the same `/api/player` code as the live site):
  send 1 STALL 3uY7Vcab1rUtrdbXyXVL77hnHSPVQ8gY6DAdCCgn8DoaA2zgpsxAVa7HRUQCaYVD3s1UqsmoChScBVAozQtVKLaj (72 -> 71,
  recipient 72 -> 73); Lanterns 4MmZZCY5bZWHDGmirSwLRG5Eit9URahVGfSCKskWjCGmbPqRi8PURV54eKxpnaDzPxdhGPfgUU9wcZeFVTVAFS4L
  (burned 50, cosmetics bit 1); feedback 28yq3irAb8kNj2P4gTY8NaphYuE8ATWTF1drX8dzg4TLhsyKGnYSNH6eBQ2PsNhNnLAhQqU8Pk9Qpo8WaYmWWLFJ
  (test values fun 3, clear yes, again no). Both test players hold 0 SOL. `traces/m4-send-upgrade-feedback.log`.
- The first Send attempt never reached the chain: the dev API's `getAccountInfo` got "fetch failed" from devnet RPC
  and the panel said "Solana devnet did not answer. Try again in a moment."; the retry went through.
- Our own test stalls, left out of the players table: SBFKm2kkP9dq7jBkmKpQyB5CSarQErjeEr2rkhptU38 (live site) and
  7Mzk6e7tsbzrxBvijA7sdtLffV7CKPZVU7j3PNkRSL4P ("ClaudeTest", local build), plus every unnamed stall from before 20 Dec.
- **End-to-end test, 20 Dec:** the first attempt stopped at setup on a 10 s connect timeout to api.devnet.solana.com
  (`traces/m4-e2e-run1-network-error.log`), after confirming `shared/game.ts` re-derives the rule-1 prices. The second
  passed all 14 checks: profit +60, replay matches (`traces/m4-e2e-run.log`). `scripts/finish-run.ts` then verified it
  (FUq1XPHhHGXy8oaSckEGTudUZncMPRwxs6EC6iP2J3FoJ88F6pBkC5FMvgAE2b6iRyojJ5P2Hk3MvtiiH9xZX9D, 60 STALL to the script's
  throwaway key). Totals: 22 verified runs (17-20 Dec), 308 STALL minted, 50 burned, supply 258.

## M5: submission pack (20 Dec 2026)

- **CI** (`.github/workflows/ci.yml`): Rust unit tests, codec check, consistency check, typecheck, app build, and the
  program built as SBPF v3 with a stack-overflow and `e_flags` check. The first run failed: `cargo build-sbf` 3.1.10
  defaults to platform tools v1.52, which has no SBPF v3 standard library ("can't find crate for `std`").
  Anchor 1.2.2 builds with v1.57; `--tools-version v1.57 --arch v3` gives the same 520,536 bytes as the deployed build
  (compared locally). Second run green.
- **e2e** now ends with `verify_run` through the same code as `/api/finish`: STALL minted = max(profit, 0), Run
  marked verified, run on today's board. Ran twice in a row, both passed (18 checks each, profit +60, 60 STALL each):
  `traces/e2e-output.log`.
- **Browser shift for `traces/e2e-run.md`** (live site, phone size, storage cleared, no wallet): +72, 163 moves,
  median confirmation 239 ms, 72 STALL minted. Played by a script clicking the real buttons; the program pace-flagged
  it (median gap 4 tenths), as designed. Last tap to the mint transaction: 7 s by block times (settle 2 s, commit 1 s,
  verify_run 4 s). The earlier 23-34 s "bell to minted line" figures were page timers on 20 Dec morning; this one is
  on-chain block times, so the two are listed separately in JUDGES.md.
- **`scripts/check-tx.ts`** now asks the RPC for transaction version 1: the ER's commit on Solana
  (fee payer `MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd`) is a version 1 transaction, which web3.js 1.x rejects.
- **Totals** (`scripts/stats.ts`, `traces/m5-stats.log`): 39 shifts set up, 25 played, all 25 settled and verified,
  14 set up and never played (still delegated: page loads with no buy). 4 market days, all VRF.
- **Secret scan of the whole git history**: no keypair JSON arrays, no PEM keys, no env values; of 149 base58 strings
  that decode to 64 bytes, 0 are Solana secret keys (each checked: the last 32 bytes are not the public key of the
  first 32), so all are signatures. `keys/`, `.env.local`, `target/`, `node_modules/`, `dist/` and `.vercel/` are ignored.
- **Cover and end card**: `docs/cover/cover.png` and `end-card.png` (1600 x 900), rendered from the HTML beside them
  with headless Chrome. Name "Toyyib Olamilekan", no location line. The prices on the cover are day 20261220's real draw.
- **Video**: not recorded (no screen recorder here). `docs/VIDEO.md` is the shot list; `docs/video-captions.srt` the
  captions.
