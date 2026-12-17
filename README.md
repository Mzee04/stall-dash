# Stall Dash

> Buy cheap, sell fast. Stock your night-market stall at today's prices, serve the rush for 60 seconds, and keep your profit as Stall Shares you own.

**Stall Dash: Buy cheap. Serve fast. Keep the profit.**

Solana Blitz v11 entry (MagicBlock, theme "Play the Market"). Devnet only.

## Status

Work in progress. Milestone M0 (setup and session-key spike) is underway. The game, live link, video and judging map come in later milestones.

## Stack (pinned)

| Piece | Version |
|---|---|
| Anchor CLI, `anchor-lang`, `anchor-spl` | 1.2.2 |
| `ephemeral-rollups-sdk` (Rust and npm) | 0.20.1 |
| `session-keys` | 3.1.1 |
| ER validator | devnet-us `MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd` (validator 2.0) |
| Rust / Solana CLI / Node | 1.99.1 / 3.1.10 / 20+ |

Program ID (devnet): `8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG`

Why these versions: [docs/decisions.md](docs/decisions.md).

## Build

```bash
npm install
anchor build
./scripts/doctor.sh
```
