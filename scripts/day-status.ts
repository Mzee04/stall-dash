// Read-only: shows today's Day (UTC) on devnet: seed source, crowd, VRF requests.
// Usage: npx ts-node scripts/day-status.ts [yyyymmdd]
import { connections } from "./lib/env";
import { SEED_SOURCE, dayPda, utcDay } from "../shared/chain";
import { DayAccount, decodeAccount } from "../shared/codec";

(async () => {
  const { base } = connections();
  const day = Number(process.argv[2] ?? utcDay());
  const info = await base.getAccountInfo(dayPda(day));
  if (!info) return console.log(`day ${day}: no Day account yet`);
  const d = decodeAccount<DayAccount>("Day", info.data);
  console.log(`day ${day}: seed ${SEED_SOURCE[d.seedSource]}, prices ${d.prices.join(",")}, crowd ${d.crowdSize}, VRF requests ${d.requestCount}, runs ${d.runs}`);
})();
