// Checks that the name, track and description are byte-identical in
// README.md, JUDGES.md and SUBMISSION.txt (brief, section 8), and that the
// 5-second pitch opens README.md and JUDGES.md. Exits 1 on any mismatch.
// Usage: npx ts-node -T scripts/check-consistency.ts
import { readFileSync } from "fs";
import { join } from "path";

const NAME = "Stall Dash";
const TRACK = "Solana Blitz v11: Play the Market";
const DESCRIPTION =
  "Stall Dash is a 60-second night-market stall game on Solana. Before each shift you buy stock at today's ingredient prices, which MagicBlock VRF draws along with today's crowd. Then you serve customers as fast as you can, and every stock, ingredient, serve and bin action is a free transaction on a MagicBlock Ephemeral Rollup. Your profit is your score, and you keep it as Stall Shares, an on-chain token in your wallet that you can hold, send or redeem for stall upgrades. No wallet install, no real money, no wager.";
const PITCH =
  "> Buy cheap, sell fast. Stock your night-market stall at today's prices, serve the rush for 60 seconds, and keep your profit as Stall Shares you own.";

const root = join(__dirname, "..");
let failed = 0;
const ok = (good: boolean, what: string) => {
  console.log(`${good ? "OK  " : "FAIL"} ${what}`);
  if (!good) failed++;
};

for (const file of ["README.md", "JUDGES.md", "SUBMISSION.txt"]) {
  const text = readFileSync(join(root, file), "utf8");
  const lines = text.split("\n");
  ok(lines.filter((l) => l.startsWith("Name: ")).every((l) => l === `Name: ${NAME}`) && lines.includes(`Name: ${NAME}`), `${file}: name "${NAME}"`);
  ok(lines.filter((l) => l.startsWith("Track: ")).every((l) => l === `Track: ${TRACK}`) && lines.includes(`Track: ${TRACK}`), `${file}: track "${TRACK}"`);
  const i = lines.indexOf("Description:");
  ok(i >= 0 && lines[i + 1] === DESCRIPTION, `${file}: description, byte for byte (${DESCRIPTION.length} chars)`);
  if (file !== "SUBMISSION.txt") {
    const firstQuote = lines.find((l) => l.startsWith("> "));
    ok(firstQuote === PITCH && lines.indexOf(PITCH) < 5, `${file}: the 5-second pitch is at the top`);
  }
}
console.log(failed ? `\n${failed} check(s) failed` : "\nConsistency check passed");
process.exit(failed ? 1 : 0);
