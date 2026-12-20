# One real browser shift, start to finish (20 Dec 2026)

Played on the live site https://stall-dash.vercel.app in Claude's built-in browser at phone size (375 x 812), on Solana
devnet and the devnet-us Ephemeral Rollup. **Not a human player:** a script in the page clicked the real buttons, about
one tap every 0.4 s after each confirmation. The program's pace heuristic flagged it for that, as designed (step 9).
The headless version of the same steps ran twice in a row: `traces/e2e-output.log` (both passed, profit +60 each).

Base-layer links: `https://explorer.solana.com/tx/<sig>?cluster=devnet`. ER links add
`?cluster=custom&customUrl=https%3A%2F%2Fdevnet-us.magicblock.app`. Times are UTC (WAT is UTC+1). Block times are
rounded to the second. Every value below came from the page, the chain (`scripts/check-tx.ts`), or the browser's clock.

| Step | What happened | Evidence |
|---|---|---|
| 1. Today's seed | Day 20261220 seeded by MagicBlock VRF, price rule 1. Prices: Noodles 4, Chili 3, Skewer 3, Tea 5, Rice 5, Greens 4 | VRF request [gynieX…6MqH](https://explorer.solana.com/tx/gynieXv6fCrKZs3row5p1p5RkZy1b7j6afbB1U7MtYGJRvzpZSqSecWdFj1QfycvfDq6P6pyibYXiy1Ctrj6MqH?cluster=devnet), callback [VgNBJF…hsHF](https://explorer.solana.com/tx/VgNBJFbrjmnkLpjk2SAKV5AcYSciNUFByadkaKG2QWCGQ1rBtm7ZM9C8RTHDmHjYDxUo3zLcJJmX5DEtm3ehsHF?cluster=devnet); Day [13XQDQ…45Cz](https://explorer.solana.com/address/13XQDQn4x9WSviBEKU2ueT56QqCgeb6TJSy36AHT45Cz?cluster=devnet) |
| 2. Fresh burner and session key | Cleared the page's storage (4 keys) and reloaded. The page made a new burner, `66ZHMxQv4VfLvHSBJpRktP3Xj6S5kecVuw2QSCKzyoLq`, and a session key; no wallet, no popup. The burner held 0 SOL before and after | `scripts/check-tx.ts --player` (below) |
| 3. Setup, sponsor pays | One transaction at 08:58:47: CreateSessionV2, CreateRun, DelegateRun. Fee payer is the sponsor `HxiXvT7esZowPAPYmpeFJWr1dNqRwUCQ1HqaHQ4xRZYA`. "Stall ready" showed 3.4 s after the reload | [3t7Cjk…k54m](https://explorer.solana.com/tx/3t7CjkVkrb5rtUpvWyKWkPVuBnnMDf4jZkSAG8o1w2X4iowoanVFThKhomejwoyf8YEVmMsuK6yhPBKQS8W9k54m?cluster=devnet); screenshot `docs/screenshots/01-stall-ready.jpg` |
| 4. Delegated | At 08:58:59, Run `EdQRqFRz1hQ9wzT6iBVAhs3GHF2wfP5KNFuy5tyQ7yUf` and RunLog `7sWS2cG7YD7gtP7ifAf4LHywEqPaXqNjsbmdGnsQXR3a` were owned on Solana by the Delegation Program `DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh` | `getAccountInfo` owner check (output below) |
| 5. Buy and open, on the ER | 26 buy taps in 5.9 s: Noodles 3, Chili 7, Skewer 5, Tea 3, Rice 4, Greens 4, stock cost 99 of 100. OPEN STALL at 09:05:14 | `docs/screenshots/02-basket-bought.jpg` (26 on-chain moves, last confirmation 238 ms, fees 0) |
| 6. 60-second shift, with refused moves | 136 moves in the rush: 9 served, 101 waved on, 0 binned. Two serves the program refused on the ER: one before opening (7010 WrongPhase, 08:59:09) and one after the bell (7015 ShiftOver, 09:06:15). A third serve with an empty plate was stopped by the app before sending, so it has no transaction | ER [gp28eh…9Yzr](https://explorer.solana.com/tx/gp28ehpp94PnDSkKg7s7HdJyH91dziAxT4GQsKPrXPzTkjqDvNA1kZijEGZgBdn3uSBhzJ64koMugjWSAWg9Yzr?cluster=custom&customUrl=https%3A%2F%2Fdevnet-us.magicblock.app) (WrongPhase), ER [4QQzKe…jKakBp](https://explorer.solana.com/tx/4QQzKeBTkQRN72VsqA5tKpVhfhSRHXh5KUr8xwK6uhZ484x25W6skZqncg4d2dhUXPQtXm3wL4A95WeAHVjKakBp?cluster=custom&customUrl=https%3A%2F%2Fdevnet-us.magicblock.app) (ShiftOver); `docs/screenshots/03-rush.jpg` |
| 7. Settle, commit, undelegate | Last tap 09:06:14 (browser clock). Settle on the ER at 09:06:16, then the commit on Solana at 09:06:17 (ProcessUndelegation for Run and RunLog; fee payer `MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd`, MagicBlock's, not ours). Run and RunLog are owned by the game program again | ER [4JeK1V…PjHg](https://explorer.solana.com/tx/4JeK1VDRisj1Gp4LwSG59jk1nZt3vZ2dnawDkgxL9EY8tXQZ5DESdFYrY79jedTedh3VfLW8eNiipLdFwtsYPjHg?cluster=custom&customUrl=https%3A%2F%2Fdevnet-us.magicblock.app), base [SAwNqM…TzD5](https://explorer.solana.com/tx/SAwNqMisJx6m5fpFGKAVD8w2HKRVkU2W2at2anuTeaNRCgawxUwp2MgkrUTbkJx1SgwSvZTTNnoSgEgWyAJTzD5?cluster=devnet) |
| 8. STALL minted | 72 STALL to the burner's new token account `4E2uLcBVnZtLBia21jajNCq2yuuFtpTa2TZaGsPMdaCT` (balance none, then 72) at 09:06:21, 7 s after the last tap. The page showed "+72 STALL minted to your stall" and Stall Shares: 72 | [48rbeh…hPg9](https://explorer.solana.com/tx/48rbehLSAvw1WS9mpPkX7GEN1C81Sbna6bJpHfCgNQ44JaCqS1LsTTbUUta9AC9VfDc2CoQ9jpsE8vjLSF3ihPg9?cluster=devnet); `docs/screenshots/04-bell-minted.jpg` |
| 9. verify_run and the board | The same transaction replayed the log on-chain: "Verified: replay of 163 moves matches, profit 72, minted 72 STALL, board rank 5 of 6, median gap 4 tenths, pace flagged". "Re-check this run on-chain" in the Verify panel then said "Replay OK: 163 moves, revenue 171 stock cost 99 profit 72, served 9". The board lists this run 5th of 6, marked ⚑ (pace flagged, listed below unflagged runs) | program log of 48rbeh…hPg9; board [9sdNpf…4GNY](https://explorer.solana.com/address/9sdNpfef9N2y24Tw1yCYMCCpN6MZS5UBy9ZPQz7E4GNY?cluster=devnet); `docs/screenshots/05-board-verify-break.jpg` |
| 10. Signatures and times | All signatures are above. The page's own measure: 163 moves on-chain, median confirmation 239 ms (send to confirmed, this browser to devnet-us). The page shows the median only; the headless runs give p50 236 and 453 ms, p95 1,106 and 882 ms | bell screen; `traces/e2e-output.log` |

Profit check: revenue 171 − stock cost 99 = +72, and 163 moves = 26 buys + 1 open + 136 rush moves.

## Chain checks (read-only)

```
$ date -u; owner check of the Run and RunLog on Solana (after setup)
2026-12-20T08:58:59.636Z Run EdQRqFRz1hQ9wzT6iBVAhs3GHF2wfP5KNFuy5tyQ7yUf owner on Solana: DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh
2026-12-20T08:58:59.819Z RunLog 7sWS2cG7YD7gtP7ifAf4LHywEqPaXqNjsbmdGnsQXR3a owner on Solana: DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh

$ npx ts-node -T scripts/check-tx.ts 3t7Cjk… SAwNqM… 48rbeh… --player 66ZHMxQv4VfLvHSBJpRktP3Xj6S5kecVuw2QSCKzyoLq
Checked 2026-12-20T09:07:09.687Z on devnet (read-only)

3t7CjkVkrb5rtUpvWyKWkPVuBnnMDf4jZkSAG8o1w2X4iowoanVFThKhomejwoyf8YEVmMsuK6yhPBKQS8W9k54m
  ok · fee payer HxiXvT7esZowPAPYmpeFJWr1dNqRwUCQ1HqaHQ4xRZYA · 2026-12-20T08:58:47.000Z
  STALL before: - | after: -
  Program log: Instruction: CreateSessionV2
  Program log: Instruction: CreateRun
  Program log: Instruction: DelegateRun

SAwNqMisJx6m5fpFGKAVD8w2HKRVkU2W2at2anuTeaNRCgawxUwp2MgkrUTbkJx1SgwSvZTTNnoSgEgWyAJTzD5
  ok · fee payer MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd · 2026-12-20T09:06:17.000Z
  STALL before: - | after: -
  Program log: Instruction: ProcessUndelegation
  Program log: Instruction: ProcessUndelegation

48rbehLSAvw1WS9mpPkX7GEN1C81Sbna6bJpHfCgNQ44JaCqS1LsTTbUUta9AC9VfDc2CoQ9jpsE8vjLSF3ihPg9
  ok · fee payer HxiXvT7esZowPAPYmpeFJWr1dNqRwUCQ1HqaHQ4xRZYA · 2026-12-20T09:06:21.000Z
  STALL before: - | after: 66ZHMxQv… 72
  Program log: Instruction: VerifyRun
  Program log: Create
  Program log: Initialize the associated token account
  Program log: Verified: replay of 163 moves matches, profit 72, minted 72 STALL, board rank 5 of 6, median gap 4 tenths, pace flagged

player 66ZHMxQv4VfLvHSBJpRktP3Xj6S5kecVuw2QSCKzyoLq: STALL 72, SOL 0
  Stall: nickname "", shifts 1, best 72, lifetime 72, cosmetics bits 0, feedback fun 0 clear 0 again 0 (1 yes, 2 no)

STALL supply 450

$ ER getTransaction for the settle and the two refused serves (devnet-us)
4JeK1VDR ok blockTime 2026-12-20T09:06:16.000Z Program log: Instruction: Settle
4QQzKeBT FAILED {"InstructionError":[0,{"Custom":7015}]} blockTime 2026-12-20T09:06:15.000Z Error Code: ShiftOver. Error Number: 7015.
gp28ehpp FAILED {"InstructionError":[0,{"Custom":7010}]} blockTime 2026-12-20T08:59:09.000Z Error Code: WrongPhase. Error Number: 7010.
```

This stall is our own test stall and is not counted as a player in JUDGES.md.
