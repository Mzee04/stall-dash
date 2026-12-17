// Reads a settled Run and its RunLog from Solana devnet, replays the packed
// move log with shared/game.ts and checks the result matches the account.
// Usage: npx ts-node scripts/check-run.ts <run address>
import { PublicKey } from "@solana/web3.js";
import { connections } from "./lib/env";
import { PROGRAM_ID, PHASE, SEED_SOURCE, baseAddrUrl, logPda } from "../shared/chain";
import { RunAccount, RunLogAccount, decodeAccount } from "../shared/codec";
import * as G from "../shared/game";

async function main() {
  const run = new PublicKey(process.argv[2]);
  const { base } = connections();
  const [ri, li] = await Promise.all([base.getAccountInfo(run), base.getAccountInfo(logPda(run))]);
  if (!ri || !li) throw new Error("run or log not found on Solana");
  console.log(`run ${run.toBase58()} owner ${ri.owner.equals(PROGRAM_ID) ? "stall-dash program (back on Solana)" : ri.owner.toBase58()}`);
  const r = decodeAccount<RunAccount>("Run", ri.data);
  const l = decodeAccount<RunLogAccount>("RunLog", li.data);
  console.log(`day ${r.day} (${SEED_SOURCE[r.seedSource]}), phase ${PHASE[r.phase]}, ${r.moveCount} moves, log ${l.len} words`);
  console.log(`account: revenue ${r.revenue}, stock cost ${r.stockCost}, profit ${r.profit}, served ${r.served}, skipped ${r.skipped}, binned ${r.binned}`);

  const st = G.newRun(r.seed, r.prices, r.demand, r.crowdSize);
  const moves = G.unpackLog(l.moves, l.len);
  let tenths = 0;
  for (const [i, m] of moves.entries()) {
    const err = G.applyMove(st, m.op, m.arg, true);
    if (err) throw new Error(`replay: move ${i} (${G.OP_NAMES[m.op]} ${m.arg}) rejected by the rules: ${err}`);
    if (st.phase === "open" && m.op !== G.Op.Open) tenths += m.dt;
  }
  const profit = st.revenue - st.stockCost;
  const same = profit === r.profit && st.revenue === r.revenue && st.stockCost === r.stockCost && st.served === r.served &&
    st.skipped === r.skipped && st.binned === r.binned && st.moves === r.moveCount;
  console.log(`replay:  revenue ${st.revenue}, stock cost ${st.stockCost}, profit ${profit}, served ${st.served}, skipped ${st.skipped}, binned ${st.binned}`);
  console.log(`serving moves span ${(tenths / 10).toFixed(1)} s by the log's slot deltas`);
  console.log(same ? "REPLAY MATCHES the on-chain run" : "REPLAY MISMATCH");
  console.log(baseAddrUrl(run));
  if (!same) process.exit(1);
}

main().catch((e) => {
  console.error("CHECK FAILED:", e.message ?? e);
  process.exit(1);
});
