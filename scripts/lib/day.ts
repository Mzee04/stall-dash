// Make sure a day has a seed: create the Day, ask MagicBlock VRF, wait for the
// callback, and if VRF stays silent use the program's visible fallback.
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { baseAddr, baseTx, sleep } from "./env";
import { configPda, dayPda, sendBase, waitFor } from "./stall";

export const VRF_QUEUE = new PublicKey("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh"); // vrf::consts::DEFAULT_QUEUE
const VRF_WAIT_S = 120;
const FALLBACK_AFTER_S = 120; // FALLBACK_AFTER_SECONDS in programs/stall-dash/src/vrf.rs
const now = () => Date.now() / 1000;
const stamp = () => new Date().toISOString().slice(11, 19);

export async function ensureDay(
  program: any,
  base: Connection,
  sponsor: Keypair,
  today: number,
  record: (step: string, layer: "base" | "ER", sig: string) => void,
) {
  const dayKey = dayPda(today);
  const requestIx = () => program.methods
    .requestDaySeed(today)
    .accountsPartial({ payer: sponsor.publicKey, day: dayKey, config: configPda(), oracleQueue: VRF_QUEUE })
    .instruction();
  let d = await program.account.day.fetchNullable(dayKey);
  if (!d) {
    const create = await program.methods.createDay(today).accountsPartial({ payer: sponsor.publicKey, day: dayKey }).instruction();
    record("2 create_day + request_day_seed: VRF request #1 (base)", "base", await sendBase(base, [create, await requestIx()], sponsor));
    d = await program.account.day.fetch(dayKey);
  } else if (d.seedSource === 0 && d.requestCount < 4 &&
             (d.requestCount === 0 || now() >= d.lastRequestAt.toNumber() + 600)) {
    record(`2 request_day_seed: VRF request #${d.requestCount + 1} (base)`, "base", await sendBase(base, [await requestIx()], sponsor));
    d = await program.account.day.fetch(dayKey);
  }
  if (d.seedSource === 0) {
    console.log(`[${stamp()}] 2 waiting up to ${VRF_WAIT_S} s for the VRF callback...`);
    const t0 = Date.now();
    const seeded = await waitFor("VRF callback", async () => {
      const x = await program.account.day.fetch(dayKey);
      return x.seedSource !== 0 ? x : undefined;
    }, VRF_WAIT_S).catch(() => undefined);
    if (seeded) {
      console.log(`    callback arrived after ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      d = seeded;
    } else {
      console.log(`    no VRF callback after ${VRF_WAIT_S} s`);
      d = await program.account.day.fetch(dayKey);
    }
  }
  if (d.seedSource === 0) {
    const since = d.requestCount > 0 ? d.lastRequestAt.toNumber() : d.createdAt.toNumber();
    while (now() < since + FALLBACK_AFTER_S + 2) await sleep(1000);
    const c = await program.account.config.fetch(configPda());
    const earlier = (c.vrfDays as number[]).filter((x) => x !== 0 && x < today);
    const src = earlier.length ? Math.max(...earlier) : 0;
    const ix = await program.methods
      .useFallbackSeed(today)
      .accountsPartial({ day: dayKey, config: configPda(), sourceDay: src ? dayPda(src) : null })
      .instruction();
    record(`2 use_fallback_seed: VRF did not answer, FALLBACK from ${src ? `day ${src}` : "the fixed seed"} (base)`, "base",
      await sendBase(base, [ix], sponsor));
    d = await program.account.day.fetch(dayKey);
  }
  // Show where the seed came from.
  const list = await base.getSignaturesForAddress(dayKey, { limit: 25 });
  for (const s of list) {
    const tx = await base.getTransaction(s.signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
    const logs: string[] = tx?.meta?.logMessages ?? [];
    if (logs.some((l) => l.includes("seeded by VRF"))) console.log(`    VRF callback (seed_day): ${baseTx(s.signature)}`);
    else if (logs.some((l) => /VRF request \d+ for day/.test(l))) console.log(`    VRF request: ${baseTx(s.signature)}`);
    else if (logs.some((l) => l.includes("FALLBACK seed"))) console.log(`    fallback: ${baseTx(s.signature)}`);
  }
  console.log(`    Day ${dayKey.toBase58()}  ${baseAddr(dayKey)}`);
  return d;
}
