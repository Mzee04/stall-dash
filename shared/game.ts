// Stall Dash rules in TypeScript, mirroring programs/stall-dash/src/{market,game,log}.rs.
// Pure: no Node or browser APIs, so scripts and the web app share it.
// The program is the authority; this copy plans moves, draws optimistic UI and
// replays logs. scripts/e2e.ts checks it against the chain on every run.

export const INGREDIENTS = ["Noodles", "Chili", "Skewer", "Tea", "Rice", "Greens"] as const;
export const DISHES = ["Tea", "Rice bowl", "Noodle bowl", "Skewer plate", "Chili noodles", "Night-market combo"] as const;
export const NOODLES = 0, CHILI = 1, SKEWER = 2, TEA = 3, RICE = 4, GREENS = 5;

const bit = (i: number) => 1 << i;
export const RECIPES = [
  bit(TEA),
  bit(RICE) | bit(GREENS),
  bit(NOODLES) | bit(GREENS),
  bit(SKEWER) | bit(CHILI),
  bit(NOODLES) | bit(CHILI) | bit(GREENS),
  bit(SKEWER) | bit(CHILI) | bit(RICE) | bit(TEA),
];
export const MENU_PRICES = [5, 12, 13, 14, 20, 26];

export const BUDGET = 100;
export const MAX_UNITS = 30;
export const SHIFT_SECONDS = 60;
export const SLOTS = 3;
export const EMPTY_SLOT = 255;
export const MAX_MOVES = 200;
export const FIXED_FALLBACK_SEED = "STALL-DASH-FIXED-FALLBACK-SEED-1";

export const recipeIngredients = (dish: number) =>
  [0, 1, 2, 3, 4, 5].filter((i) => RECIPES[dish] & bit(i));

// ------------------------------------------------------------------ market

/** Wholesale price rules, by Day.priceRule. Rule 0 (launch, 2-8 coins) ran
 *  until 19 Dec 2026; rule 1 (3-5 coins) from 20 Dec keeps every dish at or
 *  above cost on every draw. Each Day stores its prices; this re-derives them. */
export const PRICE_RULES = [
  { min: 2, spread: 7, label: "2-8 coins (launch rule, to 19 Dec)" },
  { min: 3, spread: 3, label: "3-5 coins" },
] as const;
export const PRICE_RULE = 1;
export const pricesFor = (rule: number, seed: ArrayLike<number>) =>
  Array.from({ length: 6 }, (_, i) => PRICE_RULES[rule].min + (seed[i] % PRICE_RULES[rule].spread));
export const prices = (seed: ArrayLike<number>) => pricesFor(PRICE_RULE, seed);
export const demand = (seed: ArrayLike<number>) => Array.from({ length: 6 }, (_, d) => 1 + (seed[6 + d] % 9));
/** 201 to 255: more than a 200-move shift can draw, so the line never runs dry
 *  (M1 used 40 to 60; see scripts/simulate-balance.ts). */
export const crowdSize = (seed: ArrayLike<number>) => 201 + (seed[12] % 55);

const M64 = (1n << 64n) - 1n;
function splitmix64(x: bigint): bigint {
  x = (x + 0x9e3779b97f4a7c15n) & M64;
  x = ((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n) & M64;
  x = ((x ^ (x >> 27n)) * 0x94d049bb133111ebn) & M64;
  return x ^ (x >> 31n);
}

export function customerDish(seed: ArrayLike<number>, weights: number[], index: number): number {
  let key = 0n;
  for (let i = 23; i >= 16; i--) key = (key << 8n) | BigInt(seed[i]);
  const x = splitmix64(key ^ ((BigInt(index + 1) * 0xd6e8feb86659fd93n) & M64));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Number(x % BigInt(Math.max(total, 1)));
  for (let d = 0; d < 6; d++) {
    if (r < weights[d]) return d;
    r -= weights[d];
  }
  return 5;
}

export function topDishes(weights: number[]): number[] {
  return [0, 1, 2, 3, 4, 5].sort((a, b) => weights[b] - weights[a] || a - b).slice(0, 3);
}

/** Units in proportion to (demand for the ingredient) / price, within budget.
 *  A decent default, not the best basket. */
export function suggestedBasket(p: number[], weights: number[]): number[] {
  const need = [0, 1, 2, 3, 4, 5].map((i) =>
    weights.reduce((sum, w, d) => sum + (RECIPES[d] & bit(i) ? w : 0), 0),
  );
  const score = need.map((n, i) => n / p[i]);
  const total = score.reduce((a, b) => a + b, 0);
  const basket = score.map((s, i) => Math.min(MAX_UNITS, Math.floor((BUDGET * s) / total / p[i])));
  let cost = basket.reduce((c, u, i) => c + u * p[i], 0);
  for (;;) {
    let best = -1;
    for (let i = 0; i < 6; i++) {
      if (basket[i] >= MAX_UNITS || cost + p[i] > BUDGET || score[i] === 0) continue;
      if (best < 0 || score[i] / (basket[i] + 1) > score[best] / (basket[best] + 1)) best = i;
    }
    if (best < 0) return basket;
    basket[best] += 1;
    cost += p[best];
  }
}

// ------------------------------------------------------------------ moves

export enum Op { BuyUp = 0, BuyDown = 1, Add = 2, Serve = 3, Bin = 4, Open = 5, Skip = 6 }
export const OP_NAMES = ["buy+", "buy-", "add", "serve", "bin", "open", "skip"];

export const pack = (op: Op, arg: number, dt: number) => (op << 13) | ((arg & 7) << 10) | Math.min(dt, 1023);
export const unpack = (w: number) => ({ op: (w >> 13) as Op, arg: (w >> 10) & 7, dt: w & 1023 });

export function unpackLog(bytes: ArrayLike<number>, len: number) {
  return Array.from({ length: len }, (_, i) => unpack(bytes[2 * i] | (bytes[2 * i + 1] << 8)));
}

// ------------------------------------------------------------------ rules

export type RunState = {
  seed: number[];
  prices: number[];
  demand: number[];
  crowdSize: number;
  phase: "buying" | "open" | "settled";
  basket: number[];
  stock: number[];
  plate: number;
  slots: number[];
  cursor: number;
  stockCost: number;
  revenue: number;
  served: number;
  skipped: number;
  binned: number;
  moves: number;
};

export function newRun(seed: number[], p: number[], weights: number[], crowd: number): RunState {
  return {
    seed, prices: p, demand: weights, crowdSize: crowd, phase: "buying",
    basket: [0, 0, 0, 0, 0, 0], stock: [0, 0, 0, 0, 0, 0], plate: 0,
    slots: [EMPTY_SLOT, EMPTY_SLOT, EMPTY_SLOT], cursor: 0,
    stockCost: 0, revenue: 0, served: 0, skipped: 0, binned: 0, moves: 0,
  };
}

function nextCustomer(s: RunState): number {
  if (s.cursor >= s.crowdSize) return EMPTY_SLOT;
  return customerDish(s.seed, s.demand, s.cursor++);
}

/** Applies a move in place, or returns the program's error name and leaves the
 *  state unchanged. `inTime` = the move is within 60 s of open (the program
 *  checks this with the ER clock; replay passes true). */
export function applyMove(s: RunState, op: Op, arg: number, inTime = true): string | null {
  const t = structuredCloneSafe(s);
  const err = applyInner(t, op, arg, inTime);
  if (err) return err;
  Object.assign(s, t);
  s.moves += 1;
  return null;
}

function applyInner(s: RunState, op: Op, arg: number, inTime: boolean): string | null {
  const serving = () => (s.phase !== "open" ? "WrongPhase" : !inTime ? "ShiftOver" : null);
  switch (op) {
    case Op.BuyUp:
    case Op.BuyDown: {
      if (s.phase !== "buying") return "WrongPhase";
      if (arg > 5) return "BadIngredient";
      if (op === Op.BuyUp) {
        if (s.basket[arg] >= MAX_UNITS) return "MaxUnits";
        if (s.stockCost + s.prices[arg] > BUDGET) return "OverBudget";
        s.basket[arg]++; s.stockCost += s.prices[arg];
      } else {
        if (s.basket[arg] === 0) return "NothingToReturn";
        s.basket[arg]--; s.stockCost -= s.prices[arg];
      }
      return null;
    }
    case Op.Open:
      if (s.phase !== "buying") return "WrongPhase";
      s.phase = "open";
      s.stock = [...s.basket];
      for (let i = 0; i < SLOTS; i++) s.slots[i] = nextCustomer(s);
      return null;
    case Op.Add: {
      const e = serving(); if (e) return e;
      if (arg > 5) return "BadIngredient";
      if (s.plate & bit(arg)) return "AlreadyOnPlate";
      if (s.stock[arg] === 0) return "OutOfStock";
      s.stock[arg]--; s.plate |= bit(arg);
      return null;
    }
    case Op.Serve: {
      const e = serving(); if (e) return e;
      if (arg >= SLOTS) return "BadSlot";
      const dish = s.slots[arg];
      if (dish === EMPTY_SLOT) return "NoCustomer";
      if (s.plate !== RECIPES[dish]) return "WrongPlate";
      s.revenue += MENU_PRICES[dish]; s.served++; s.plate = 0;
      s.slots[arg] = nextCustomer(s);
      return null;
    }
    case Op.Bin: {
      const e = serving(); if (e) return e;
      if (s.plate === 0) return "EmptyPlate";
      s.plate = 0; s.binned++;
      return null;
    }
    case Op.Skip: {
      const e = serving(); if (e) return e;
      if (arg >= SLOTS) return "BadSlot";
      if (s.slots[arg] === EMPTY_SLOT) return "NoCustomer";
      s.skipped++;
      s.slots[arg] = nextCustomer(s);
      return null;
    }
  }
  return "UnknownOp";
}

function structuredCloneSafe(s: RunState): RunState {
  return { ...s, basket: [...s.basket], stock: [...s.stock], slots: [...s.slots] };
}

export const canMake = (s: RunState, dish: number) =>
  recipeIngredients(dish).every((i) => s.stock[i] > 0 || s.plate & bit(i));

// ------------------------------------------------------------------ replay (mirror of game.rs `replay`)

/** Serving span over 60 s allowed by the replay (REPLAY_SLACK_TENTHS in game.rs). */
export const REPLAY_SLACK_TENTHS = 30;
export const PACE_MIN_MOVES = 20;

export type ReplayResult = {
  ok: boolean;
  why?: string;
  state: RunState;
  profit: number;
  servingTenths: number;
  medianGap: number;
  paceFlagged: boolean;
};

/** Replays a packed log from a fresh run (same rules as the program) and returns
 *  the result plus the pace numbers `verify_run` computes. */
export function replayLog(seed: number[], p: number[], weights: number[], crowd: number, moves: { op: Op; arg: number; dt: number }[]): ReplayResult {
  const st = newRun(seed, p, weights, crowd);
  const gaps: number[] = [];
  let servingTenths = 0;
  for (const [i, m] of moves.entries()) {
    const serving = st.phase === "open";
    const err = applyMove(st, m.op, m.arg, true);
    if (err) return { ok: false, why: `move ${i} (${OP_NAMES[m.op]} ${m.arg}) breaks the rules: ${err}`, state: st, profit: 0, servingTenths, medianGap: 0, paceFlagged: false };
    if (serving) {
      servingTenths += m.dt;
      gaps.push(m.dt);
    }
  }
  gaps.sort((a, b) => a - b);
  const n = gaps.length;
  const q = (num: number, den: number) => (n === 0 ? 0 : gaps[Math.floor(((n - 1) * num) / den)]);
  const medianGap = q(1, 2);
  const paceFlagged = n >= PACE_MIN_MOVES && (medianGap <= 1 || q(3, 4) - q(1, 4) <= 1);
  const tooLong = servingTenths > SHIFT_SECONDS * 10 + REPLAY_SLACK_TENTHS;
  return {
    ok: !tooLong,
    why: tooLong ? "serving moves run past the 60 s shift" : undefined,
    state: st,
    profit: st.revenue - st.stockCost,
    servingTenths,
    medianGap,
    paceFlagged,
  };
}
