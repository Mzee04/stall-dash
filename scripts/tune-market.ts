// Price-range tuning with the shared rules (shared/game.ts), no chain.
// Same 1,000 simulated days as scripts/simulate-balance.ts (fixed splitmix64
// seed stream; simulation only, real days use MagicBlock VRF seeds).
// For each candidate wholesale price rule it plays three baskets:
//   thoughtful: buys whole recipe sets for dishes that sell above cost, in
//               proportion to demand, and waves on customers for other dishes
//   suggested:  the app's Suggested basket, served greedily (a new player)
//   careless:   the same number of units of every ingredient, served greedily
// at 1.5 and 2 taps per second, to the 60 s bell or the 200-move log cap.
// It also checks every possible price draw for each dish's worst margin.
// Usage: npx ts-node -T scripts/tune-market.ts [days=1000]
import * as G from "../shared/game";

const DAYS = Number(process.argv[2] ?? 1000);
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

type Rule = { name: string; min: number; spread: number };
const RULES: Rule[] = [
  { name: "2 + s mod 7 (2-8, brief)", min: 2, spread: 7 },
  { name: "2 + s mod 5 (2-6)", min: 2, spread: 5 },
  { name: "2 + s mod 4 (2-5)", min: 2, spread: 4 },
  { name: "3 + s mod 3 (3-5)", min: 3, spread: 3 },
  { name: "2 + s mod 3 (2-4)", min: 2, spread: 3 },
  { name: "1 + s mod 4 (1-4)", min: 1, spread: 4 },
];
const priceOf = (r: Rule, seed: number[]) => Array.from({ length: 6 }, (_, i) => r.min + (seed[i] % r.spread));
const dishCost = (p: number[], d: number) => G.recipeIngredients(d).reduce((c, i) => c + p[i], 0);
const margin = (p: number[], d: number) => G.MENU_PRICES[d] - dishCost(p, d);

function thoughtfulBasket(p: number[], w: number[]): number[] {
  const good = [0, 1, 2, 3, 4, 5].filter((d) => margin(p, d) > 0);
  const sets = Array(6).fill(0);
  if (!good.length) return sets;
  const unit = good.reduce((c, d) => c + w[d] * dishCost(p, d), 0);
  for (const d of good) sets[d] = Math.floor((G.BUDGET * w[d]) / unit);
  const units = () => {
    const u = Array(6).fill(0);
    for (let d = 0; d < 6; d++) for (const i of G.recipeIngredients(d)) u[i] += sets[d];
    return u;
  };
  const cost = () => units().reduce((c, n, i) => c + n * p[i], 0);
  for (;;) {
    // top up one more set of the dish most under its demand share, best margin first
    const fits = good.filter((d) => cost() + dishCost(p, d) <= G.BUDGET && G.recipeIngredients(d).every((i) => units()[i] < G.MAX_UNITS));
    if (!fits.length) break;
    fits.sort((a, b) => sets[a] / w[a] - sets[b] / w[b] || margin(p, b) - margin(p, a));
    sets[fits[0]]++;
  }
  return units().map((n) => Math.min(n, G.MAX_UNITS));
}

const carelessBasket = (p: number[]) => {
  const total = p.reduce((a, b) => a + b, 0);
  const n = Math.floor(G.BUDGET / total);
  return Array(6).fill(n);
};

function play(seed: number[], p: number[], basket: number[], pace: number, choosy: boolean): number {
  const w = G.demand(seed);
  const st = G.newRun(seed, p, w, G.crowdSize(seed));
  for (let i = 0; i < 6; i++) for (let k = 0; k < basket[i]; k++) G.applyMove(st, G.Op.BuyUp, i);
  G.applyMove(st, G.Op.Open, 0);
  let t = 0;
  const move = (op: G.Op, arg = 0) => {
    if (st.moves >= G.MAX_MOVES) return false;
    if (G.applyMove(st, op, arg) !== null) throw new Error(`illegal ${G.OP_NAMES[op]} ${arg}`);
    t += 1 / pace;
    return true;
  };
  const wanted = (d: number) => !choosy || margin(p, d) > 0;
  while (t < 60 && st.moves < G.MAX_MOVES) {
    const slot = st.slots.findIndex((d) => d !== G.EMPTY_SLOT && wanted(d) &&
      G.recipeIngredients(d).every((i) => st.stock[i] > 0 || st.plate & (1 << i)));
    if (slot < 0) {
      if (st.slots.every((s) => s === G.EMPTY_SLOT)) break;
      if (!move(G.Op.Skip, st.slots.findIndex((s) => s !== G.EMPTY_SLOT))) break;
      continue;
    }
    const recipe = G.RECIPES[st.slots[slot]];
    if (st.plate & ~recipe) { if (!move(G.Op.Bin)) break; continue; }
    const missing = G.recipeIngredients(st.slots[slot]).find((i) => !(st.plate & (1 << i)));
    if (!(missing !== undefined ? move(G.Op.Add, missing) : move(G.Op.Serve, slot))) break;
  }
  return st.revenue - st.stockCost;
}

const pct = (a: number[], q: number) => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((q / 100) * s.length))];
};
const row = (xs: number[]) =>
  `min ${pct(xs, 0)} p10 ${pct(xs, 10)} p50 ${pct(xs, 50)} p90 ${pct(xs, 90)} max ${pct(xs, 100)} | >0 ${((xs.filter((x) => x > 0).length / xs.length) * 100).toFixed(1)}% | 30-80 ${((xs.filter((x) => x >= 30 && x <= 80).length / xs.length) * 100).toFixed(1)}%`;

const all = seeds(DAYS);
console.log(`${DAYS} simulated days (simulation seeds, not VRF). Profit per shift.\n`);
for (const r of RULES) {
  const worst = [0, 1, 2, 3, 4, 5].map((d) => G.MENU_PRICES[d] - G.recipeIngredients(d).length * (r.min + r.spread - 1));
  console.log(`== ${r.name}: worst-case margin per dish (Tea..Combo) ${worst.join(", ")}`);
  for (const pace of [1.5, 2]) {
    const th = all.map((s) => { const p = priceOf(r, s); return play(s, p, thoughtfulBasket(p, G.demand(s)), pace, true); });
    const sg = all.map((s) => { const p = priceOf(r, s); return play(s, p, G.suggestedBasket(p, G.demand(s)), pace, false); });
    const cl = all.map((s) => { const p = priceOf(r, s); return play(s, p, carelessBasket(p), pace, false); });
    console.log(`  ${pace}/s thoughtful  ${row(th)}`);
    console.log(`  ${pace}/s suggested   ${row(sg)}`);
    console.log(`  ${pace}/s careless    ${row(cl)}`);
  }
}
