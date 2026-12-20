# Demo video kit (about 2 minutes)

Record the real live site on devnet (brief, section 9). Captions: upload `docs/video-captions.srt` with the video on
YouTube (unlisted), or burn them in. Every caption states only measured facts (sources in JUDGES.md).

**Before recording**
- macOS: Cmd+Shift+5, "Record Selected Portion", around a phone-sized browser window (about 430 x 900) or full Chrome.
- A fresh Chrome profile or a guest window, no wallet extension, so the "no wallet" claim is visible.
- Check today's margins first: `npx ts-node -T scripts/day-basket.ts` prints each dish's margin and a thoughtful basket.
  Buy that basket by hand so the shift ends in profit.
- Keep a second tab on https://stall-dash.vercel.app ready with the Your stall panel for the Send / Upgrade shot (that
  stall needs 50+ STALL, so play one shift there first).

| Time | Show on screen | Caption |
|---|---|---|
| 0:00-0:05 | The price chalkboard, first frame | Buy cheap, sell fast. Stock your night-market stall at today's prices, serve the rush for 60 seconds, and keep your profit as Stall Shares you own. |
| 0:05-0:20 | Paste the link in a fresh window; "Stall ready" appears with no popup. Click "VRF draw #..." and show the Day on Explorer, then the VRF callback from the Verify panel. | No wallet, no install. Today's prices come from a MagicBlock VRF draw. |
| 0:20-0:35 | Buy: tap + on cheap ingredients the crowd wants, fewer of the dear ones; budget and stock cost update. | Every tap is a free transaction on a MagicBlock Ephemeral Rollup. |
| 0:35-1:05 | OPEN STALL, serve the rush. Point at the HUD: profit, on-chain moves, last confirmation ms, fees 0, the signature ticker. Let a crate hit 0. | 60 seconds. Each move is checked by the program and signed by a session key. |
| 1:05-1:20 | The bell: revenue, stock cost, profit; "+N STALL minted", the verify_run link, rank on today's board. | At the bell the program replays your whole shift and mints your profit as STALL. |
| 1:20-1:35 | Your stall: Send a few STALL to another address; Upgrade stall (burn 50 for Lanterns), lanterns change colour. | Stall Shares are an SPL token you own: send them, or burn them for stall upgrades. |
| 1:35-1:50 | Verify panel: "Re-check this run on-chain" shows "Replay OK". Try to break it: Buy over budget, Use a stranger's key; the refusals appear. | Try to cheat: the program refuses, and you can see the failed transaction. |
| 1:50-2:00 | Real players: the count and one quote (from JUDGES.md). End card `docs/cover/end-card.png`. | [FILL: N players, M shifts, one quote] Stall Dash. Buy cheap. Serve fast. Keep the profit. |

Notes
- Minting appears 23-34 s after the bell (measured 20 Dec); cut the wait in editing and say so in the caption if asked.
- The end card and cover read "Toyyib Olamilekan" with no location line.
- After upload: put the link in SUBMISSION.txt ("Pitch & Demo"), README.md and LAUNCH_THREAD.md post 1.
