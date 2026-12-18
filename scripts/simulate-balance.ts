// Balance simulation with the shared rules (shared/game.ts), no chain.
// 1,000 simulated days: each day's 32-byte seed comes from a fixed splitmix64
// stream (simulation only; the game's real seeds come from MagicBlock VRF).
// For each day a bot buys the Suggested basket, opens, then taps at a steady
// pace: bin a wrong plate, add what the first makeable ticket needs, serve;
// if no ticket is makeable it waves the first customer on. It stops at 60 s,
// at the 200-move log cap, or when no customer is left.
// Compares the M1 crowd (40-60) with the M2 crowd (201-255).
// Usage: npx ts-node scripts/simulate-balance.ts [days=1000]
import * as G from "../shared/game";

const DAYS = Number(process.argv[2] ?? 1000);
const PACES = [2, 3, 4]; // taps per second
const M64 = (1n << 64n) - 1n;

function seeds(n: number): number[][] {
  let x = 0x5eed_57a1_1da5_0001n;
  const next = () => {
    x = (x + 0x9e3779b97f4a7c15n) & M64;
    let z = x;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & M64;
    return z ^ (z >> 31n);
  };
  return Array.from({ length: n }, () => {
    const out: number[] = [];
    for (let i = 0; i < 4; i++) {
      const v = next();
      for (let b = 0; b < 8; b++) out.push(Number((v >> BigInt(8 * b)) & 0xffn));
    }
    return out;
  });
}

type Outcome = { end: "time" | "crowd" | "log"; endS: number; profit: number; moves: number; buys: number; served: number; skipped: number };

function play(seed: number[], crowd: number, pace: number): Outcome {
  const p = G.prices(seed), d = G.demand(seed);
  const st = G.newRun(seed, p, d, crowd);
  const target = G.suggestedBasket(p, d);
  for (let i = 0; i < 6; i++) for (let k = 0; k < target[i]; k++) G.applyMove(st, G.Op.BuyUp, i);
  const buys = st.moves;
  G.applyMove(st, G.Op.Open, 0);
  const tap = 1 / pace;
  let t = 0;
  const out = (end: Outcome["end"]): Outcome => ({
    end, endS: Math.min(t, 60), profit: st.revenue - st.stockCost, moves: st.moves, buys, served: st.served, skipped: st.skipped,
  });
  const move = (op: G.Op, arg = 0) => {
    if (st.moves >= G.MAX_MOVES) return false;
    if (G.applyMove(st, op, arg) !== null) throw new Error(`bot made an illegal move ${G.OP_NAMES[op]} ${arg}`);
    t += tap;
    return true;
  };
  while (t < 60) {
    if (st.moves >= G.MAX_MOVES) return out("log");
    if (st.slots.every((s) => s === G.EMPTY_SLOT)) return out("crowd");
    const slot = st.slots.findIndex((dish) =>
      dish !== G.EMPTY_SLOT && G.recipeIngredients(dish).every((i) => st.stock[i] > 0 || st.plate & (1 << i)));
    if (slot < 0) {
      if (!move(G.Op.Skip, st.slots.findIndex((s) => s !== G.EMPTY_SLOT))) return out("log");
      continue;
    }
    const recipe = G.RECIPES[st.slots[slot]];
    if (st.plate & ~recipe) {
      if (!move(G.Op.Bin)) return out("log");
      continue;
    }
    const missing = G.recipeIngredients(st.slots[slot]).find((i) => !(st.plate & (1 << i)));
    if (missing !== undefined) {
      if (!move(G.Op.Add, missing)) return out("log");
    } else if (!move(G.Op.Serve, slot)) return out("log");
  }
  return out("time");
}

const pct = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))];
};

const all = seeds(DAYS);
const formulas: [string, (s: number[]) => number][] = [
  ["M1 crowd 40-60", (s) => 40 + (s[12] % 21)],
  ["M2 crowd 201-255", (s) => G.crowdSize(s)],
];
console.log(`${DAYS} simulated days, Suggested basket + greedy bot, shift ends at 60 s / 200-move log / empty line`);
for (const [name, crowd] of formulas) {
  console.log(`\n${name}`);
  console.log("pace   ended: time  crowd   log | line empty at p50/p10 s | log full at p50 s | moves p50 | profit p10/p50/p90 | profitable");
  for (const pace of PACES) {
    const r = all.map((s) => play(s, crowd(s), pace));
    const by = (e: string) => r.filter((x) => x.end === e);
    const share = (e: string) => `${((by(e).length / r.length) * 100).toFixed(1).padStart(5)}%`;
    const crowdEnd = by("crowd").map((x) => x.endS);
    const logEnd = by("log").map((x) => x.endS);
    const profits = r.map((x) => x.profit);
    console.log(
      `${pace}/s   ${share("time")} ${share("crowd")} ${share("log")} | ${crowdEnd.length ? `${pct(crowdEnd, 50).toFixed(0)} / ${pct(crowdEnd, 10).toFixed(0)}` : "never"}`.padEnd(54) +
        ` | ${logEnd.length ? pct(logEnd, 50).toFixed(0) : "never"}`.padEnd(19) +
        ` | ${pct(r.map((x) => x.moves), 50)}`.padEnd(12) +
        ` | ${pct(profits, 10)} / ${pct(profits, 50)} / ${pct(profits, 90)}`.padEnd(21) +
        ` | ${((profits.filter((x) => x > 0).length / r.length) * 100).toFixed(1)}%`,
    );
  }
}
const buys = all.map((s) => G.suggestedBasket(G.prices(s), G.demand(s)).reduce((a, b) => a + b, 0));
console.log(`\nSuggested basket size: p10 ${pct(buys, 10)}, p50 ${pct(buys, 50)}, p90 ${pct(buys, 90)} buy moves`);
