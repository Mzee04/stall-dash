// Read-only, free: simulates the program's `check_run` on a settled run (the
// program replays the move log on devnet) and prints the program's verdict.
// Usage: npx ts-node scripts/recheck-run.ts <run>
import { PublicKey, Transaction } from "@solana/web3.js";
import { connections } from "./lib/env";
import { configPda, dayPda, logPda } from "../shared/chain";
import { ConfigAccount, RunAccount, buildIx, decodeAccount } from "../shared/codec";

(async () => {
  const { base } = connections();
  const run = new PublicKey(process.argv[2]);
  const r = decodeAccount<RunAccount>("Run", (await base.getAccountInfo(run))!.data);
  const tx = new Transaction().add(buildIx("check_run", { run, log: logPda(run), day: dayPda(r.day) }));
  // Fee payer: the sponsor's public key. A simulation checks no signature and pays nothing.
  tx.feePayer = decodeAccount<ConfigAccount>("Config", (await base.getAccountInfo(configPda()))!.data).sponsor;
  tx.recentBlockhash = (await base.getLatestBlockhash()).blockhash;
  const sim = await base.simulateTransaction(tx.compileMessage(), undefined as any);
  console.log(sim.value.err ? `REJECTED ${JSON.stringify(sim.value.err)}` : "OK");
  for (const l of sim.value.logs ?? []) if (/Program log|failed|consumed/.test(l)) console.log("  " + l);
})();
