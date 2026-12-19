// Read-only: every Stall (player profile) on devnet, oldest first, with
// nickname, shifts, best and lifetime profit, cosmetics and feedback.
// For the JUDGES.md players table: outside players are matched by nickname and
// date with the people who played; our own test stalls are not listed there.
// Usage: npx ts-node scripts/list-players.ts [--since 2026-12-20T00:00Z]
import bs58 from "bs58";
import { connections } from "./lib/env";
import { PROGRAM_ID, nicknameText } from "../shared/chain";
import { StallAccount, decodeAccount, idl } from "../shared/codec";

const yn = (v: number) => (v === 1 ? "yes" : v === 2 ? "no" : "-");

(async () => {
  const { base } = connections();
  const i = process.argv.indexOf("--since");
  const since = i > 0 ? Date.parse(process.argv[i + 1]) / 1000 : 0;
  const disc = (idl.accounts as { name: string; discriminator: number[] }[]).find((a) => a.name === "Stall")!.discriminator;
  const found = await base.getProgramAccounts(PROGRAM_ID, { filters: [{ memcmp: { offset: 0, bytes: bs58.encode(Buffer.from(disc)) } }] });
  const rows = found
    .map(({ pubkey, account }) => ({ pubkey, s: decodeAccount<StallAccount>("Stall", account.data) }))
    .filter(({ s }) => s.createdAt >= since)
    .sort((a, b) => a.s.createdAt - b.s.createdAt);
  console.log(`${rows.length} stall(s)${since ? ` created since ${new Date(since * 1000).toISOString()}` : ""}`);
  console.log("created (UTC)      player        nickname          shifts  best  lifetime  cosm  fun clear again");
  for (const { s } of rows) {
    console.log(
      `${new Date(s.createdAt * 1000).toISOString().slice(0, 16).replace("T", " ")}   ${s.player.toBase58().slice(0, 10)}…  ` +
        `${(nicknameText(s.nickname) || "-").padEnd(16)}  ${String(s.shifts).padStart(6)}  ${String(s.shifts ? s.bestProfit : "-").padStart(4)}  ` +
        `${String(s.lifetimeProfit).padStart(8)}  ${String(s.cosmetics).padStart(4)}  ${String(s.feedbackFun || "-").padStart(3)} ${yn(s.feedbackClear).padStart(5)} ${yn(s.feedbackAgain).padStart(5)}`,
    );
  }
})();
