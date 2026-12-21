# Stall Dash

> Buy cheap, sell fast. Stock your night-market stall at today's prices, serve the rush for 60 seconds, and keep your profit as Stall Shares you own.

**Stall Dash: Buy cheap. Serve fast. Keep the profit.**

Name: Stall Dash

Track: Solana Blitz v11: Play the Market

Description:
Stall Dash is a 60-second night-market stall game on Solana. Before each shift you buy stock at today's ingredient prices, which MagicBlock VRF draws along with today's crowd. Then you serve customers as fast as you can, and every stock, ingredient, serve and bin action is a free transaction on a MagicBlock Ephemeral Rollup. Your profit is your score, and you keep it as Stall Shares, an on-chain token in your wallet that you can hold, send or redeem for stall upgrades. No wallet install, no real money, no wager.

## Play it (no wallet, no install)

**https://stall-dash.vercel.app** on Solana devnet, in any browser, phone or desktop.

**Demo video (2 min):** https://youtu.be/wCV_TBSt6a4

1. Read today's chalkboard: six ingredient prices drawn by MagicBlock VRF, and what the crowd wants.
2. Buy stock (or tap **Suggested basket**) within the 100-coin budget, then **OPEN STALL**.
3. Serve for 60 seconds: tap a ticket's ingredients, then **SERVE**. Every tap is a real Ephemeral Rollup transaction.
4. At the bell your profit is replayed on-chain and minted to you as STALL. Open **Verify this run** to check it yourself.
5. Before a shift, open **Try to break it** and send real cheats; the program refuses each one.

Judges: [JUDGES.md](JUDGES.md) has the 2-minute path, the rubric map, the MagicBlock integration table, measured numbers and limits.

## How it works

- **Day market (VRF).** Once a day `request_day_seed` asks MagicBlock VRF for a seed; the callback `seed_day` derives today's
  prices (3-5 coins per ingredient), demand weights, crowd size and customer order from it, the same for everyone.
- **Shift (Ephemeral Rollup + session keys).** A sponsor-paid setup creates the player's Stall, Run and move log and
  delegates the Run and log to the devnet-us ER. A session key signs every move; the program checks budget, phase,
  recipe and the 60-second clock on each one and packs it into a 2-byte log entry.
- **Bell (Solana).** `settle` commits and undelegates the Run. `verify_run` replays the committed log, mints the profit
  as STALL (an SPL token whose mint authority is a program PDA) and writes the day's board.
- **Your stall.** Send STALL to any address; burn 50 / 120 / 250 STALL for lanterns, a signboard or an awning colour.

## Evidence (devnet)

| What | Where |
|---|---|
| Program | [8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG](https://explorer.solana.com/address/8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG?cluster=devnet) |
| STALL mint | [FyCNPYxVWNJqXe4Tt6iyjc2sQnLZmbC2bb3ozZViL8m3](https://explorer.solana.com/address/FyCNPYxVWNJqXe4Tt6iyjc2sQnLZmbC2bb3ozZViL8m3?cluster=devnet) |
| One browser shift on the live site, every step with signatures and screenshots | [traces/e2e-run.md](traces/e2e-run.md) (20 Dec: +72, 72 STALL minted 7 s after the last tap) |
| The scripted shift, twice in a row (setup to verify_run and mint) | [traces/e2e-output.log](traces/e2e-output.log) (20 Dec, both passed); older: [traces/m4-e2e-run.log](traces/m4-e2e-run.log), [traces/m1-e2e-run3.log](traces/m1-e2e-run3.log) |
| VRF request and callback | [request](https://explorer.solana.com/tx/4bvF43nNqF1V3PNNua7a56QBUMsRjTeZrb2AkqwPuWb6MVyDQ99FgsR1NtbpLysQSY5JEeBzmpy5a6wzqUPjK391?cluster=devnet), [callback](https://explorer.solana.com/tx/2t6thKX264sKQwmsBeqyX4EZNfLgpmco9coF2LQsvGucwCtsvNThcfRSH7vm1192qB9GTxxzHUbojU4N9Zea9LgT?cluster=devnet) (day 20261217) |
| Verify and mint (26 STALL) | [4aUqf8aC...](https://explorer.solana.com/tx/4aUqf8aCn18czzbFp8ZyDFfr2zsFSWDggdu6c5PzvyUTw6z5vFWwX84grPSJoKV2f1h9ewtoUuQsdJ3x3S8oSP7r?cluster=devnet) |
| Send, Upgrade, feedback | [send 1 STALL](https://explorer.solana.com/tx/3uY7Vcab1rUtrdbXyXVL77hnHSPVQ8gY6DAdCCgn8DoaA2zgpsxAVa7HRUQCaYVD3s1UqsmoChScBVAozQtVKLaj?cluster=devnet), [burn 50 for Lanterns](https://explorer.solana.com/tx/4MmZZCY5bZWHDGmirSwLRG5Eit9URahVGfSCKskWjCGmbPqRi8PURV54eKxpnaDzPxdhGPfgUU9wcZeFVTVAFS4L?cluster=devnet), [feedback](https://explorer.solana.com/tx/28yq3irAb8kNj2P4gTY8NaphYuE8ATWTF1drX8dzg4TLhsyKGnYSNH6eBQ2PsNhNnLAhQqU8Pk9Qpo8WaYmWWLFJ?cluster=devnet) ([trace](traces/m4-send-upgrade-feedback.log)) |
| A shift under the 3-5 coin prices (+72, live site) | [verify_run, 72 STALL minted](https://explorer.solana.com/tx/3vjAeTqLsuyZenmi88vGnU3H3HfwSBFRezjXRiBh1rpahqk7LjbpB9xDi8kGXwzUYeebkhFRSvzQpmfRf9X3RWBB?cluster=devnet), [VRF request](https://explorer.solana.com/tx/gynieXv6fCrKZs3row5p1p5RkZy1b7j6afbB1U7MtYGJRvzpZSqSecWdFj1QfycvfDq6P6pyibYXiy1Ctrj6MqH?cluster=devnet) and [callback](https://explorer.solana.com/tx/VgNBJFbrjmnkLpjk2SAKV5AcYSciNUFByadkaKG2QWCGQ1rBtm7ZM9C8RTHDmHjYDxUo3zLcJJmX5DEtm3ehsHF?cluster=devnet) for day 20261220 |
| Try to break it | [traces/m3-live-try-to-break-it.log](traces/m3-live-try-to-break-it.log) and the table in [JUDGES.md](JUDGES.md) |
| Decisions, measurements, upgrades | [docs/decisions.md](docs/decisions.md) |

## Status

- **M0-M3** done: program, ER moves with session keys, VRF day market, web app with a sponsor, live deploy, on-chain
  replay, STALL mint, daily board, Your stall, Verify panel, Try to break it.
- **M4** done: wider price gap (3-5 coins from 20 Dec), end-of-shift feedback, Send and Upgrade checked on-chain.
- **M5** done: submission pack ([SUBMISSION.txt](SUBMISSION.txt), CI, [traces/e2e-run.md](traces/e2e-run.md),
  cover in [docs/cover](docs/cover), video plan in [docs/VIDEO.md](docs/VIDEO.md)), plus UX polish (provisional bell
  progress, basket margin preview, 44 px mobile touch targets, yesterday's board fallback, and optional serve chimes).
  Demo video recorded and linked (https://youtu.be/wCV_TBSt6a4); ready for submission.

Local: `npm run dev:api` (sponsor key from `keys/`) and `npm run dev`. Tests: `npm test` (Rust unit tests, codec check
against Anchor's coder, consistency check, typecheck, production build); `npx ts-node scripts/e2e.ts` plays one real
shift on devnet. CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs the tests and builds the program as SBPF v3.

## Stack (pinned)

| Piece | Version |
|---|---|
| Anchor CLI, `anchor-lang`, `anchor-spl` | 1.2.2 |
| `ephemeral-rollups-sdk` (Rust and npm) | 0.20.1 |
| `session-keys` | 3.1.1 |
| ER validator | devnet-us `MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd` (validator 2.0) |
| Rust / Solana CLI / Node | 1.99.1 / 3.1.10 (build), Agave 4.0.0 (deploy) / 20+ |

Program ID (devnet): `8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG`

Why these versions: [docs/decisions.md](docs/decisions.md).

## Build

```bash
npm install
anchor build              # SBPF v3, size-optimized
cargo test -p stall-dash  # Rust unit tests (rules, market, log)
./scripts/deploy.sh       # needs Agave CLI 4.0.0 in .toolchain/agave (see docs/decisions.md)
./scripts/doctor.sh
```

## Devnet scripts

```bash
npx ts-node scripts/e2e.ts              # one real shift end to end, prints Explorer links
npx ts-node scripts/day-seed.ts         # today's VRF seed (or the visible fallback)
npx ts-node scripts/settle-run.ts <run> # settle a run whose time is up (anyone can)
npx ts-node scripts/finish-run.ts <run> # verify_run + mint for a settled run (anyone can)
npx ts-node scripts/check-run.ts <run>  # replay a run's log offline and compare with the chain
npx ts-node scripts/list-players.ts     # every stall: nickname, shifts, best profit, feedback
npx ts-node scripts/check-tx.ts <sig>... [--player <key>]  # STALL balance changes and program logs
npx ts-node -T scripts/tune-market.ts   # price-range balance simulation (1,000 simulated days)
npx ts-node -T scripts/day-basket.ts    # today's margins and a thoughtful basket
npx ts-node -T scripts/stats.ts         # totals: shifts started, settled, verified, moves, VRF days, STALL
npx ts-node -T scripts/check-consistency.ts  # name, track, description identical in README, JUDGES, SUBMISSION
```
