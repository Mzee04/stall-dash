# Stall Dash

> Buy cheap, sell fast. Stock your night-market stall at today's prices, serve the rush for 60 seconds, and keep your profit as Stall Shares you own.

**Stall Dash: Buy cheap. Serve fast. Keep the profit.**

Solana Blitz v11 entry (MagicBlock, theme "Play the Market"). Devnet only.

## Status

Work in progress.
- **M0** (setup, session-key spike): done.
- **M1** (program core): done. `scripts/e2e.ts` plays a full 60-second shift on devnet: VRF day seed, setup, delegation to the ER,
  session-key moves on the ER, rejected cheats, settle with commit and undelegate, and a replay check of the committed move log.
  Evidence: [docs/decisions.md](docs/decisions.md), [traces/](traces/).
- **M2** (web UI, sponsor): plays full shifts in the browser on devnet with no wallet; Vercel project linked, not deployed yet.
  Local: `npm run dev:api` (sponsor key from `keys/`) and `npm run dev`. Checks: `npx ts-node scripts/check-run.ts <run>`,
  `npx ts-node scripts/simulate-balance.ts`, `npx ts-node scripts/day-status.ts`.
- Next: live URL checks (incognito, phones), then M3 STALL mint, `verify_run`, leaderboard, Verify and "Try to break it" panels.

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
```
