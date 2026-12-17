// Measures ways to send a burst of ER moves for one run, to pick the browser's
// move pipeline. Gets a run from the local sponsor API (npm run dev:api), sends
// N buy moves (Tea up/down, so the budget never runs out) per mode, then opens,
// waits out the shift and settles so nothing is left delegated.
//   serial     : send, wait for the ER's reply (preflight on), next
//   window3    : up to 3 in flight, preflight on (what the first UI did)
//   skip-seq   : skipPreflight, send the next as soon as the ER accepted the
//                previous one, confirm by polling signature statuses
//   skip-burst : skipPreflight, all sends fired at once
// Usage: npx ts-node scripts/pipeline-bench.ts [N=20]
import bs58 from "bs58";
import nacl from "tweetnacl";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { connections, sleep, percentile } from "./lib/env";
import { PROGRAM_ID, errorName } from "../shared/chain";
import { buildIx, decodeAccount, RunAccount } from "../shared/codec";
import { ErSender } from "../shared/er";
import { setupMessage } from "../shared/session";
import { waitFor } from "./lib/stall";

const N = Number(process.argv[2] ?? 20);
const API = "http://localhost:8787";

async function main() {
  const { base, er } = connections();
  const burner = Keypair.generate();
  const session = Keypair.generate();
  const ts = Math.floor(Date.now() / 1000);
  const msg = new TextEncoder().encode(setupMessage(burner.publicKey.toBase58(), session.publicKey.toBase58(), ts));
  const res = await fetch(`${API}/api/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ player: burner.publicKey.toBase58(), session: session.publicKey.toBase58(), ts, sig: bs58.encode(nacl.sign.detached(msg, burner.secretKey)) }),
  });
  const body: any = await res.json();
  if (body.status !== "ready") throw new Error(JSON.stringify(body));
  for (const b64 of body.txs) {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    tx.partialSign(burner, session);
    const sig = await base.sendRawTransaction(tx.serialize());
    await base.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash!, lastValidBlockHeight: body.lastValidBlockHeight }, "confirmed");
  }
  const run = new PublicKey(body.run);
  const log = new PublicKey(body.log);
  const token = new PublicKey(body.sessionToken);
  await waitFor("ER", async () => ((await er.getAccountInfo(run))?.owner.equals(PROGRAM_ID) ? true : undefined), 30);
  console.log(`run ${run.toBase58()} ready on the ER; ${N} moves per mode`);

  let seq = 0;
  const sender = new ErSender(er);
  const acc = { signer: session.publicKey, run, log, sessionToken: token };
  const nextIx = () => {
    const s = seq++;
    return buildIx("buy_stock", acc, { seq: s, ingredient: 3, up: s % 2 === 0 });
  };
  const chainCount = async () => decodeAccount<RunAccount>("Run", (await er.getAccountInfo(run))!.data).moveCount;
  const signed = (ix: any, hash: string) => {
    const tx = new Transaction().add(ix);
    tx.feePayer = session.publicKey;
    tx.recentBlockhash = hash;
    tx.sign(session);
    return tx;
  };
  const report = async (mode: string, t0: number, lat: number[], fails: string[]) => {
    const total = Date.now() - t0;
    console.log(
      `${mode.padEnd(10)} ${N} moves in ${total} ms (${(total / N).toFixed(0)} ms/move) | per-move p50 ${percentile(lat, 50)} p95 ${percentile(lat, 95)} ms | failed ${fails.length}${fails.length ? ` (${[...new Set(fails)].join(", ")})` : ""} | chain move_count ${await chainCount()} (expected ${seq})`,
    );
  };

  // serial
  {
    const lat: number[] = [], fails: string[] = [];
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
      const r = await sender.send(nextIx(), session);
      lat.push(r.ms);
      if (!r.ok) fails.push(r.error);
    }
    await report("serial", t0, lat, fails);
  }

  // window3 with preflight and BadSequence retry
  {
    const lat: number[] = [], fails: string[] = [];
    const t0 = Date.now();
    const ixs = Array.from({ length: N }, nextIx);
    const done = new Array(N).fill(false);
    let next = 0;
    let retries = 0;
    const worker = async () => {
      while (next < N) {
        const i = next++;
        for (let attempt = 0; ; attempt++) {
          while (i > 0 && !done[i - 1]) await sleep(5);
          const r = await sender.send(ixs[i], session, attempt > 0);
          lat.push(r.ms);
          if (r.ok) break;
          if (/BadSequence/.test(r.error) && attempt < 8) {
            retries++;
            continue;
          }
          fails.push(r.error);
          break;
        }
        done[i] = true;
      }
    };
    // note: a worker waits for its predecessor before a *retry* only after a failed first try
    await Promise.all([worker(), worker(), worker()]);
    await report("window3", t0, lat, fails);
    console.log(`           (${retries} BadSequence retries)`);
  }

  // skipPreflight, sequential accept
  for (const mode of ["skip-seq", "skip-burst"]) {
    const fails: string[] = [];
    const hash = await sender.blockhash(true);
    const txs = Array.from({ length: N }, () => signed(nextIx(), hash));
    const sigs = txs.map((t) => bs58.encode(t.signature!));
    const sentAt: number[] = [];
    const t0 = Date.now();
    if (mode === "skip-seq") {
      for (const t of txs) {
        sentAt.push(Date.now());
        await er.sendRawTransaction(t.serialize(), { skipPreflight: true });
      }
    } else {
      await Promise.all(txs.map((t) => (sentAt.push(Date.now()), er.sendRawTransaction(t.serialize(), { skipPreflight: true }))));
    }
    const acceptedMs = Date.now() - t0;
    const doneAt = new Array(N).fill(0);
    while (doneAt.some((d) => d === 0) && Date.now() - t0 < 20_000) {
      const st = (await er.getSignatureStatuses(sigs)).value;
      st.forEach((s, i) => {
        if (s && !doneAt[i]) {
          doneAt[i] = Date.now();
          if (s.err) fails.push(errorName(JSON.stringify(s.err)));
        }
      });
      await sleep(40);
    }
    const lat = doneAt.map((d, i) => (d ? d - sentAt[i] : 99_999));
    await report(mode, t0, lat, fails);
    console.log(`           (all ${N} accepted by the ER after ${acceptedMs} ms)`);
    // keep seq in step with the chain for the next mode
    seq = await chainCount();
  }

  // clean up: open, wait out the shift, settle
  const open = await sender.send(buildIx("open_stall", acc, { seq: seq++ }), session);
  console.log(`open ${open.ok ? "ok" : open.error}; waiting 62 s to settle`);
  await sleep(62_000);
  const s = await sender.send(buildIx("settle", { payer: session.publicKey, run, log }), session);
  console.log(`settle ${s.ok ? "ok" : s.error} ${s.sig}`);
}

main().catch((e) => {
  console.error("BENCH FAILED:", e.message ?? e);
  process.exit(1);
});
