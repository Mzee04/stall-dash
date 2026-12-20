// Read-only test helper: today's market from the Day account, each dish's
// margin, and a thoughtful basket (whole recipe sets for dishes that sell above
// cost, in proportion to demand; the same strategy as scripts/tune-market.ts).
// Prints JSON for the test bot. Usage: npx ts-node -T scripts/day-basket.ts [yyyymmdd]
import { connections } from "./lib/env";
import { dayPda, utcDay } from "../shared/chain";
import { DayAccount, decodeAccount } from "../shared/codec";
import * as G from "../shared/game";

(async () => {
  const { base } = connections();
  const id = Number(process.argv[2] ?? utcDay());
  const info = await base.getAccountInfo(dayPda(id));
  if (!info) throw new Error(`no Day ${id} yet`);
  const day = decodeAccount<DayAccount>("Day", info.data);
  if (day.seedSource === 0) throw new Error(`Day ${id} is not seeded yet`);
  const p = Array.from(day.prices), w = Array.from(day.demand);
  const cost = (d: number) => G.recipeIngredients(d).reduce((c, i) => c + p[i], 0);
  const margin = (d: number) => G.MENU_PRICES[d] - cost(d);
  const good = [0, 1, 2, 3, 4, 5].filter((d) => margin(d) > 0);
  const sets = Array(6).fill(0);
  const unit = good.reduce((c, d) => c + w[d] * cost(d), 0);
  for (const d of good) sets[d] = Math.floor((G.BUDGET * w[d]) / unit);
  const units = () => {
    const u = Array(6).fill(0);
    for (let d = 0; d < 6; d++) for (const i of G.recipeIngredients(d)) u[i] += sets[d];
    return u;
  };
  const spend = () => units().reduce((c, n, i) => c + n * p[i], 0);
  for (;;) {
    const fits = good.filter((d) => spend() + cost(d) <= G.BUDGET && G.recipeIngredients(d).every((i) => units()[i] < G.MAX_UNITS));
    if (!fits.length) break;
    fits.sort((a, b) => sets[a] / w[a] - sets[b] / w[b] || margin(b) - margin(a));
    sets[fits[0]]++;
  }
  console.error(`day ${id} rule ${day.priceRule} source ${day.seedSource}; prices ${G.INGREDIENTS.map((n, i) => `${n} ${p[i]}`).join(", ")}`);
  console.error(`margins ${G.DISHES.map((n, d) => `${n} ${margin(d)}`).join(", ")}; demand ${w.join(",")}; basket cost ${spend()}`);
  console.log(JSON.stringify({
    want: Object.fromEntries(G.INGREDIENTS.map((n, i) => [n, units()[i]])),
    good: good.map((d) => G.DISHES[d]),
    cost: spend(),
  }));
})();
