// Request a day's seed from MagicBlock VRF, or use the visible fallback if VRF
// stays silent. Usage: npx ts-node scripts/day-seed.ts [yyyymmdd]  (default: today, UTC)
import { baseTx, connections, loadKeypair } from "./lib/env";
import { ensureDay } from "./lib/day";
import { SEED_SOURCE, makeProgram, utcDay } from "./lib/stall";
import * as G from "../shared/game";

async function main() {
  const day = Number(process.argv[2] ?? utcDay());
  const { base } = connections();
  const sponsor = loadKeypair("sponsor");
  const d = await ensureDay(makeProgram(base, sponsor), base, sponsor, day, (step, _layer, sig) =>
    console.log(`${step}\n    ${baseTx(sig)}`),
  );
  console.log(`day ${day}: seed source ${SEED_SOURCE[d.seedSource]}` + (d.seedSource === 2 ? `, from ${d.fallbackFrom || "the fixed seed"}` : ""));
  console.log(`prices: ${G.INGREDIENTS.map((n, i) => `${n} ${d.prices[i]}`).join(" | ")}; crowd ${d.crowdSize}`);
}

main().catch((e) => {
  console.error("FAILED:", e.message ?? e);
  process.exit(1);
});
