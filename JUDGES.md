# Stall Dash: for judges

> Buy cheap, sell fast. Stock your night-market stall at today's prices, serve the rush for 60 seconds, and keep your profit as Stall Shares you own.

Name: Stall Dash

Track: Solana Blitz v11: Play the Market

Description:
Stall Dash is a 60-second night-market stall game on Solana. Before each shift you buy stock at today's ingredient prices, which MagicBlock VRF draws along with today's crowd. Then you serve customers as fast as you can, and every stock, ingredient, serve and bin action is a free transaction on a MagicBlock Ephemeral Rollup. Your profit is your score, and you keep it as Stall Shares, an on-chain token in your wallet that you can hold, send or redeem for stall upgrades. No wallet install, no real money, no wager.

**Play:** https://stall-dash.vercel.app (Solana devnet, any browser, phone or desktop). No wallet, no install, no sign-up.

## 2-minute path

| Step | Do this | You should see |
|---|---|---|
| 1. Open | Open the link in a fresh browser window. | Today's chalkboard: six ingredient prices labelled "Today's market: VRF draw #yyyymmdd" with an Explorer link, the crowd's top dishes, three customers, and "Stall ready" once your stall is set up on Solana (3.8 s after navigation in our measured load, from Lagos). |
| 2. Buy | Tap **Suggested basket** (or use - / + on the crates), then **OPEN STALL**. | Stock cost stays within the 100-coin budget. Every tap is an Ephemeral Rollup transaction; the signatures appear in the ticker. |
| 3. Serve | For 60 seconds: tap the ingredients a ticket shows, then **SERVE**. **BIN** clears a wrong plate; **✕** waves a customer on. | The HUD leads with profit, then stock left, then "On-chain moves: N \| last confirmation N ms \| fees 0" and live ER signatures. |
| 4. Bell | Wait for the bell. | Revenue, stock cost and profit. Then "+N STALL minted" (or "no shares" for a loss) with the `verify_run` transaction, your token account and your rank on today's board. PENDING: measured time from bell to mint. |
| 5. Verify | Open **Verify this run**. | Links to the program, the Day and its price rule, the VRF request and callback, the setup and delegation, the settle on the ER, the commit back to Solana, and the verify-and-mint. **Re-check this run on-chain** asks the program to replay the move log (a free simulation) and prints "Replay OK"; **Replay it here** replays it in your browser. |
| 6. Try to break it | Next shift, before opening, open **Try to break it**. | Four cheats sent for real; each shows the program's refusal and the failed transaction. The run is unchanged. |
| 7. Your stall | Tap the **Stall Shares** chip. | Balance, lifetime and best profit, shifts, Send, Upgrade stall (burns 50 / 120 / 250 STALL), Explorer links. |

## Rubric map

| Criterion | What Stall Dash shows | Where you see it |
|---|---|---|
| Creativity | A market played with your hands: VRF sets today's prices and crowd, you buy stock, sell by serving in 60 s, keep profit as Stall Shares | Screen 1 chalkboard, profit counter, Your stall |
| Technical depth | Every action is a program-checked ER transaction signed by a session key; one VRF seed derives prices, demand and crowd; visible fallback; packed move log; on-chain replay check; program-minted SPL shares | Verify panel, Try to break it, traces/, program source (`programs/stall-dash/src/`) |
| Showcasing Solana | Up to 200 free, fast on-chain moves per shift (61 to 144 in our measured shifts) with live confirmation times; owned token visible in any wallet and transferable; daily leaderboard on Solana | HUD, Explorer links, Today's board |
| Eligibility | Uses the Ephemeral Rollup, VRF and session keys | Table below |

## MagicBlock integration

| Feature | Where it is used | Why the game needs it |
|---|---|---|
| Ephemeral Rollup (devnet-us, `ephemeral-rollups-sdk` 0.20.1) | The Run and its move log are delegated at setup. Every buy, ingredient, serve, bin, open and settle is an ER transaction checked by the program. `settle` commits and undelegates both accounts back to Solana. | A shift is up to 200 checked moves in about a minute (61 to 144 in our measured shifts). On the base layer each move would pay a fee from a funded key and wait for a Solana slot; on the ER they are free and confirmed in about 0.3 s (measured below). |
| VRF (`ephemeral-rollups-sdk` vrf, default queue) | `request_day_seed` once a day (cron or first visitor); the oracle calls back `seed_day`, which stores one 32-byte seed. Prices, demand, crowd size and the customer sequence all come from it. | Everyone must face the same unpredictable market. A server or browser random number could be steered by us or by a player. If VRF does not answer within 2 minutes, a labelled fallback seed is used and that day gets its own board. |
| Session keys (`session-keys` 3.1.1, `SessionTokenV2`) | Setup registers a session key for the player's burner key; the session key signs every ER move. The sponsor pays setup rent. | No wallet popup on any move, and no SOL in the player's keys. A stranger's key is refused (`NotYourRun`, 7027). |

Score settlement: after the commit, the sponsor sends `verify_run` as a second Solana transaction (anyone can send it; `scripts/finish-run.ts` is the crank). It replays the committed log under the program's rules, mints `max(profit, 0)` STALL (mint authority is a program PDA), and writes the day's top-20 board. We did not try chaining this as a Magic Action on the commit: a plain second transaction was simpler and needs no extra trust.

## Real outside players

PENDING: none yet. The share message is drafted and waiting for approval; this table lists only people who are not us and not our own browsers.

| Nickname | Date | Shifts | Best profit | Feedback (fun 1-5, clear in 5 s, play again) |
|---|---|---|---|---|

`npx ts-node scripts/list-players.ts --since <date>` lists every stall on devnet with its feedback.

## Measured numbers

All on Solana devnet with the devnet-us ER, measured from Lagos. Each row names its source.

| What | Value | Source |
|---|---|---|
| ER move confirmation, live site, desktop | median 293 ms over 144 moves | run HBYPMv23hwQRRX83aDfuE2NDym1RqCgKByKLvyp7psKG, `traces/m2-live-shift-check.log` |
| ER move confirmation, live site, phone size | median 272 ms over 61 moves | `traces/m2-live-android-shift-check.log` |
| ER reply, scripted shift | p50 255 to 392 ms, p95 756 to 1,982 ms (3 runs, 104 moves each) | `traces/m1-e2e-run*.log` |
| Fees paid by the player | 0 SOL: the sponsor pays setup, ER moves carry no fee, and the player's keys hold 0 SOL | PENDING: burner balance check |
| Sponsor cost per shift (rent for Stall, Run, log, session token, delegation) | about 0.0094 SOL | sponsor balance 1.9906 to 1.9405 SOL over 5 setups, `docs/decisions.md` |
| VRF callback after request | 1.1 s (day 20261217) | request 4bvF43nNqF1V3PNNua7a56QBUMsRjTeZrb2AkqwPuWb6MVyDQ99FgsR1NtbpLysQSY5JEeBzmpy5a6wzqUPjK391, callback 2t6thKX264sKQwmsBeqyX4EZNfLgpmco9coF2LQsvGucwCtsvNThcfRSH7vm1192qB9GTxxzHUbojU4N9Zea9LgT |
| On-chain replay cost | 51,831 compute units for a 144-move log | `check_run` simulation, `docs/decisions.md` (M3) |
| Shifts verified by replay | PENDING | Board accounts per day |
| STALL minted | PENDING | `getTokenSupply` on mint FyCNPYxVWNJqXe4Tt6iyjc2sQnLZmbC2bb3ozZViL8m3 |
| First load to "Stall ready" | 3.8 s (cached assets); HTML first byte 0.54 to 0.63 s | `docs/decisions.md` (M2) |
| Balance, simulated (not real play) | thoughtful basket: profit p50 54, inside 30-80 on 88.7% of 1,000 simulated days, profitable on all | `scripts/tune-market.ts`, `traces/m4-tune-market.log` |

## Try to break it (live, refused by the program)

| Attempt | Program's answer | Failed transaction |
|---|---|---|
| Buy 13 crates at once: 104 coins on a 100-coin budget | 7013 OverBudget | ER FmLNRk9HcE8jZfTBvpejjXBggqA4wCoyZf7ck8XPZ1HwuMbgsT9YNmjXGTu5hVDFCzd1mWagM5PAdpURoTc8ufN |
| Serve a customer before the stall opens | 7010 WrongPhase | ER 67AD84MPFtkqk35Yi7BtKfWuD7hdomCRksmz1vCmJb5uAfKuLG8sv8RLLRYrvA25roL9WNATFdZgXShijb8vakow |
| Buy on someone's stall with a stranger's key | 7027 NotYourRun | ER 35mrGDL7mutYDgLft63LfmLPpP58W97aYnMVMi8j7crFm5NQ9Uqry8owUWptB22dTgXp37znsvLHAAnRWe75cTYd |
| Hand the board a run account the program never wrote | 3002 AccountDiscriminatorMismatch | free simulation on devnet, nothing sent (labelled on screen) |
| Serve after the 60-second bell | 7015 ShiftOver | tried automatically at every bell |

ER transactions open on Explorer with the custom RPC `https://devnet-us.magicblock.app` (the in-app links do this for you). Signatures: `traces/m3-live-try-to-break-it.log`.

## Honest limits

- **Casual board.** Anyone can open a new browser and get a new stall. Caps: 40 shifts per player per day and 300 shifts per day in all (UTC days), read from chain state. The board keeps each day's top 20.
- **Bots can play well, but they can't forge scores.** Every board entry comes from replaying the committed move log under the program's rules. The pace flag (near-constant or very fast move gaps) is a heuristic, tuned only on our own bots so far; flagged runs are listed below the rest and still mint.
- **Fallback days.** If VRF does not answer within 2 minutes, the day reuses the most recent earlier VRF seed (or, if there is none, the fixed published seed `STALL-DASH-FIXED-FALLBACK-SEED-1`, 32 ASCII bytes, in `programs/stall-dash/src/market.rs`), says so on the chalkboard, and gets its own board. Every day so far was seeded by VRF.
- **Your stall lives in this browser.** The burner key is in localStorage: clearing site data loses access to that stall and its STALL.
- **Prices changed on 20 Dec.** Days to 19 Dec used the brief's starting range (2-8 coins), which could leave no profitable dish; from 20 Dec prices are 3-5 coins. Each Day stores its own prices and rule, so older runs still replay.
- **A run holds at most 200 moves.** Very fast players can fill it before the bell.
- **Devnet only.** A devnet sponsor key pays setup rent; setup pauses if its balance falls below 0.15 SOL.
