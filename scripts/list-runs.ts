// Read-only: lists a day's runs on devnet (UTC yyyymmdd, default today), on Solana or still delegated to the ER.
// Usage: npx ts-node scripts/list-runs.ts [yyyymmdd]
import bs58 from "bs58";
import { connections } from "./lib/env";
import { DELEGATION_PROGRAM, PROGRAM_ID, utcDay } from "../shared/chain";
import { RunAccount, decodeAccount, idl } from "../shared/codec";

const PHASES = ["buying", "serving", "settled"];

(async () => {
  const { base } = connections();
  const day = Number(process.argv[2] ?? utcDay());
  const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === "Run")!.discriminator;
  const dayBytes = Buffer.alloc(4);
  dayBytes.writeUInt32LE(day);
  // Run layout: discriminator 8, version 1, player 32, then day (u32).
  const filters = [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(disc)) } }, { memcmp: { offset: 41, bytes: bs58.encode(dayBytes) } }];
  const rows: string[] = [];
  for (const [owner, label] of [[PROGRAM_ID, "on Solana"], [DELEGATION_PROGRAM, "delegated"]] as const) {
    for (const { pubkey, account } of await base.getProgramAccounts(owner, { filters })) {
      const r = decodeAccount<RunAccount>("Run", account.data);
      rows.push(`${pubkey.toBase58()}  ${label.padEnd(9)}  nonce ${r.nonce}  ${(PHASES[r.phase] ?? r.phase).toString().padEnd(7)}  moves ${r.moveCount}  profit ${r.profit}`);
    }
  }
  console.log(`day ${day}: ${rows.length} run(s)`);
  rows.forEach((r) => console.log(r));
})();
