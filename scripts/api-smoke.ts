// Smoke test of the sponsor API as a browser would use it: sign the setup
// message with a fresh burner, get the sponsor-signed setup transaction(s), add
// the burner's and session key's signatures, send, and check the run is
// delegated and served by the ER. With --settle it then opens the stall, waits
// out the 60 s and settles, so it leaves nothing behind.
// Usage: npx ts-node scripts/api-smoke.ts [api base URL, default http://localhost:8787] [--settle]
import bs58 from "bs58";
import nacl from "tweetnacl";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { baseTx, connections, erTx, sleep } from "./lib/env";
import { DELEGATION_PROGRAM, PROGRAM_ID } from "../shared/chain";
import { buildIx } from "../shared/codec";
import { ErSender } from "../shared/er";
import { setupMessage } from "../shared/session";
import { waitFor } from "./lib/stall";

async function main() {
  const api = process.argv.find((a) => a.startsWith("http")) ?? "http://localhost:8787";
  const settle = process.argv.includes("--settle");
  const { base, er } = connections();
  const burner = Keypair.generate();
  const session = Keypair.generate();
  console.log(`API ${api}\nburner ${burner.publicKey.toBase58()}  session ${session.publicKey.toBase58()}`);

  let body: any;
  const t0 = Date.now();
  for (let i = 0; i < 40; i++) {
    const ts = Math.floor(Date.now() / 1000);
    const msg = new TextEncoder().encode(setupMessage(burner.publicKey.toBase58(), session.publicKey.toBase58(), ts));
    const sig = bs58.encode(nacl.sign.detached(msg, burner.secretKey));
    const r = await fetch(`${api}/api/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ player: burner.publicKey.toBase58(), session: session.publicKey.toBase58(), ts, sig }),
    });
    body = await r.json();
    console.log(`POST /api/setup -> ${r.status} ${body.status ?? body.error}${body.action ? ` (${body.action})` : ""}${body.fallbackInS !== undefined ? `, fallback in ${body.fallbackInS}s` : ""}`);
    if (r.status !== 202) break;
    await sleep(2000);
  }
  if (body.status !== "ready") throw new Error(`setup not ready: ${JSON.stringify(body)}`);
  console.log(`day ${body.day} (seed source ${body.seedSource}), nonce ${body.nonce}, ${body.txs.length} transaction(s), API answered in ${Date.now() - t0} ms`);

  for (const b64 of body.txs) {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    const signers = [burner, session].filter((k) => tx.signatures.some((s) => s.publicKey.equals(k.publicKey)));
    tx.partialSign(...signers);
    const raw = tx.serialize();
    const sig = await base.sendRawTransaction(raw);
    const res = await base.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash!, lastValidBlockHeight: body.lastValidBlockHeight }, "confirmed");
    if (res.value.err) throw new Error(`setup tx failed ${sig}: ${JSON.stringify(res.value.err)}`);
    console.log(`setup tx (${raw.length} bytes): ${baseTx(sig)}`);
  }
  const run = new PublicKey(body.run);
  const log = new PublicKey(body.log);
  const owner = (await base.getAccountInfo(run))?.owner;
  console.log(`run owner on Solana: ${owner?.equals(DELEGATION_PROGRAM) ? "Delegation Program (delegated)" : owner?.toBase58()}`);
  await waitFor("the ER to serve the run", async () => ((await er.getAccountInfo(run))?.owner.equals(PROGRAM_ID) ? true : undefined), 30);
  console.log(`ER serves the run ${((Date.now() - t0) / 1000).toFixed(1)} s after the first API call`);

  if (settle) {
    const erSend = new ErSender(er);
    const acc = { signer: session.publicKey, run, log, sessionToken: new PublicKey(body.sessionToken) };
    const open = await erSend.send(buildIx("open_stall", acc, { seq: 0 }), session);
    console.log(`open_stall: ${open.ok ? "ok" : open.error} ${open.ms} ms  ${erTx(open.sig)}`);
    await sleep(62_000);
    const s = await erSend.send(buildIx("settle", { payer: session.publicKey, run, log }), session);
    console.log(`settle: ${s.ok ? "ok" : s.error}  ${erTx(s.sig)}`);
    await waitFor("the run back on Solana", async () => ((await base.getAccountInfo(run))?.owner.equals(PROGRAM_ID) ? true : undefined), 90);
    console.log("run back on Solana");
  }
}

main().catch((e) => {
  console.error("SMOKE FAILED:", e.message ?? e);
  process.exit(1);
});
