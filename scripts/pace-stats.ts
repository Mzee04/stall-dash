// Read-only: move-gap statistics (in 1/10 s, from the ER slot clock) for every settled run
// on Solana, to calibrate the pace flag. Usage: npx ts-node scripts/pace-stats.ts
import bs58 from "bs58";
import { connections } from "./lib/env";
import { PROGRAM_ID, logPda } from "../shared/chain";
import { RunAccount, RunLogAccount, decodeAccount, idl } from "../shared/codec";
import * as G from "../shared/game";

(async () => {
  const { base } = connections();
  const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === "Run")!.discriminator;
  const runs = await base.getProgramAccounts(PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(disc)) } }] });
  const settled = runs.map((x) => ({ key: x.pubkey, r: decodeAccount<RunAccount>("Run", x.account.data) })).filter((x) => x.r.phase === 2 && x.r.openedAt > 0);
  const logs = await base.getMultipleAccountsInfo(settled.map((x) => logPda(x.key)));
  console.log("run       day       moves serving  median  q1  q3  p10  share<=1  profit");
  settled.forEach((x, i) => {
    const li = logs[i];
    if (!li) return;
    const l = decodeAccount<RunLogAccount>("RunLog", li.data);
    const moves = G.unpackLog(l.moves, l.len);
    const open = moves.findIndex((m) => m.op === G.Op.Open);
    const gaps = moves.slice(open + 1).map((m) => m.dt).sort((a, b) => a - b);
    if (gaps.length < 5) return;
    const q = (f: number) => gaps[Math.floor((gaps.length - 1) * f)];
    const fast = gaps.filter((g) => g <= 1).length / gaps.length;
    console.log(`${x.key.toBase58().slice(0, 8)}  ${x.r.day}  ${String(x.r.moveCount).padStart(5)} ${String(gaps.length).padStart(7)}  ${String(q(0.5)).padStart(6)} ${String(q(0.25)).padStart(3)} ${String(q(0.75)).padStart(3)} ${String(q(0.1)).padStart(4)}  ${fast.toFixed(2).padStart(8)}  ${x.r.profit}`);
  });
})();
