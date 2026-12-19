// The finish crank: sends `verify_run` for settled runs that are back on Solana
// (same code as /api/finish), with the sponsor key from keys/sponsor.json
// (loaded into this process only, never printed).
// Usage: npx ts-node scripts/finish-run.ts <run> ...   or   --day [yyyymmdd] for every settled run of a day
import fs from "fs";
import path from "path";
import bs58 from "bs58";
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, baseTxUrl, utcDay } from "../shared/chain";
import { RunAccount, decodeAccount, idl } from "../shared/codec";

process.env.SPONSOR_SECRET_KEY ||= fs.readFileSync(path.join(__dirname, "..", "keys", "sponsor.json"), "utf8");

(async () => {
  const { context, finishRun } = await import("../server/sponsor");
  const { base } = context();
  let runs: PublicKey[];
  if (process.argv[2] === "--day") {
    const day = Number(process.argv[3] ?? utcDay());
    const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === "Run")!.discriminator;
    const le = Buffer.alloc(4);
    le.writeUInt32LE(day);
    const found = await base.getProgramAccounts(PROGRAM_ID, {
      filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(disc)) } }, { memcmp: { offset: 41, bytes: bs58.encode(le) } }],
    });
    runs = found.filter((x) => decodeAccount<RunAccount>("Run", x.account.data).phase === 2).map((x) => x.pubkey);
    console.log(`day ${day}: ${runs.length} settled run(s) on Solana`);
  } else {
    runs = process.argv.slice(2).map((a) => new PublicKey(a));
  }
  for (const run of runs) {
    try {
      const r = await finishRun(run);
      console.log(
        `${run.toBase58()}  profit ${r.profit}  shares ${r.shares}  rank ${r.rank ?? "-"} of ${r.verifiedRuns}` +
          `${r.paceFlagged ? "  pace flagged" : ""}  ${r.already ? "(already verified)" : baseTxUrl(r.sig!)}`,
      );
    } catch (e: any) {
      console.log(`${run.toBase58()}  FAILED: ${e.message ?? e}`);
    }
  }
})();
