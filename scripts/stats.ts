// Read-only: the measured totals for JUDGES.md, from devnet chain state.
//   days: VRF vs fallback (Day accounts)
//   shifts: started (Run accounts on Solana, plus runs still delegated to the ER, found by address),
//           settled, verified, pace flagged, median moves per settled shift
//   STALL: minted by verify_run (sum of verified profits), supply now
// Our own test stalls are not split out here: until outside players arrive, every shift is ours.
// Usage: npx ts-node -T scripts/stats.ts
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import { connections, percentile } from "./lib/env";
import { FINISH, PROGRAM_ID, SEED_SOURCE, mintPda, runPda } from "../shared/chain";
import { DayAccount, RunAccount, StallAccount, decodeAccount, idl } from "../shared/codec";

const discOf = (name: string) =>
  bs58.encode(Buffer.from((idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === name)!.discriminator));

(async () => {
  const { base, er } = connections();
  const all = async <T>(name: string) =>
    (await base.getProgramAccounts(PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: discOf(name) } }] }))
      .map(({ pubkey, account }) => ({ pubkey, a: decodeAccount<T>(name, account.data) }));
  const [days, runs, stalls] = [await all<DayAccount>("Day"), await all<RunAccount>("Run"), await all<StallAccount>("Stall")];
  console.log(`# Stall Dash devnet totals, ${new Date().toISOString()} (program ${PROGRAM_ID.toBase58()})\n`);

  days.sort((x, y) => x.a.day - y.a.day);
  console.log(`days: ${days.length}; ` + days.map(({ a }) => `${a.day} ${SEED_SOURCE[a.seedSource]}`).join(", "));

  // A run still on the ER is owned by the Delegation Program on Solana, so getProgramAccounts misses it.
  // Each player's runs sit at runPda(player, day, nonce): probe the next nonces for every stall and day.
  const onSolana = new Set(runs.map((r) => r.pubkey.toBase58()));
  let delegated = 0;
  const erPhase: Record<string, number> = {};
  for (const { a: s } of stalls) {
    for (const { a: d } of days) {
      for (let nonce = 0; nonce < 50; nonce++) {
        const key = runPda(s.player, d.day, nonce);
        if (onSolana.has(key.toBase58())) continue;
        const info = await base.getAccountInfo(key);
        if (!info) break;
        delegated++;
        const onEr = await er.getAccountInfo(key);
        const r = onEr ? decodeAccount<RunAccount>("Run", onEr.data) : undefined;
        const what = !r ? "not on the ER" : r.phase === 0 ? (r.moveCount ? "bought stock, never opened" : "set up, never played") : r.phase === 1 ? "opened, never settled" : "settled on the ER, not committed";
        erPhase[what] = (erPhase[what] ?? 0) + 1;
      }
    }
  }
  const settled = runs.filter((r) => r.a.phase === 2);
  const verified = settled.filter((r) => r.a.finishFlags & FINISH.VERIFIED);
  const flagged = verified.filter((r) => r.a.finishFlags & FINISH.PACE_FLAGGED);
  const started = runs.length + delegated;
  const pct = (n: number) => `${((100 * n) / started).toFixed(0)}%`;
  console.log(`stalls (players' profiles): ${stalls.length}`);
  console.log(`shifts started: ${started} (${runs.length} back on Solana, ${delegated} still delegated to the ER)`);
  console.log(`  still on the ER: ${Object.entries(erPhase).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}`);
  console.log(`settled: ${settled.length} (${pct(settled.length)}); verified by replay: ${verified.length} (${pct(verified.length)}); pace flagged: ${flagged.length}`);
  const moves = settled.map((r) => r.a.moveCount);
  console.log(`moves per settled shift: median ${percentile(moves, 50)}, min ${Math.min(...moves)}, max ${Math.max(...moves)}`);
  const profits = verified.map((r) => r.a.profit);
  console.log(`profit per verified shift: median ${percentile(profits, 50)}, min ${Math.min(...profits)}, max ${Math.max(...profits)}`);
  for (const { a: d } of days) {
    const v = verified.filter((r) => r.a.day === d.day);
    console.log(`  ${d.day}: ${runs.filter((r) => r.a.day === d.day).length} on Solana, ${v.length} verified, profits ${v.map((r) => r.a.profit).join(" ")}`);
  }
  const minted = verified.reduce((sum, r) => sum + Math.max(r.a.profit, 0), 0);
  console.log(`STALL minted by verify_run: ${minted}; supply now ${(await base.getTokenSupply(mintPda())).value.uiAmountString}`);
})();
