// Settle delegated runs whose time is up: commit and undelegate them. Anyone
// can call `settle` (the program checks the clock), so this signs with a fresh
// 0-SOL key; ER transactions are free.
// Usage: npx ts-node scripts/settle-run.ts <run pubkey> [<run pubkey> ...]
import { Keypair, PublicKey } from "@solana/web3.js";
import { GetCommitmentSignature } from "@magicblock-labs/ephemeral-rollups-sdk";
import { baseTx, connections, erTx, loadKeypair } from "./lib/env";
import { ErSender, PROGRAM_ID, logPda, makeProgram, waitFor } from "./lib/stall";

const PHASES = ["buying", "open", "settled"];

async function main() {
  const runs = process.argv.slice(2).map((a) => new PublicKey(a));
  if (runs.length === 0) throw new Error("usage: settle-run.ts <run pubkey> ...");
  const { base, er } = connections();
  const program: any = makeProgram(base, loadKeypair("sponsor"));
  const erSend = new ErSender(er);
  for (const run of runs) {
    const info = await waitFor("the run on the ER", () => er.getAccountInfo(run).then((i) => i ?? undefined), 20);
    const r: any = program.coder.accounts.decode("run", info.data);
    console.log(`run ${run.toBase58()}: phase ${PHASES[r.phase]}, ${r.moveCount} moves, created ${r.createdAt}, opened ${r.openedAt}`);
    const payer = Keypair.generate();
    const ix = await program.methods.settle().accountsPartial({ payer: payer.publicKey, run, log: logPda(run) }).instruction();
    const res = await erSend.send(ix, payer);
    if (!res.ok) {
      console.log(`  not settled: ${res.error}  ${erTx(res.sig)}`);
      continue;
    }
    console.log(`  settle (ER): ${erTx(res.sig)}`);
    const commit = await GetCommitmentSignature(res.sig, er);
    console.log(`  commit (base): ${baseTx(commit)}`);
    const back = await waitFor("the run back on Solana", async () => {
      const i = await base.getAccountInfo(run);
      return i?.owner.equals(PROGRAM_ID) ? i : undefined;
    }, 90);
    const f: any = program.coder.accounts.decode("run", back.data);
    console.log(`  back on Solana: phase ${PHASES[f.phase]}, revenue ${f.revenue}, stock cost ${f.stockCost}, profit ${f.profit}`);
  }
}

main().catch((e) => {
  console.error("FAILED:", e.message ?? e);
  process.exit(1);
});
