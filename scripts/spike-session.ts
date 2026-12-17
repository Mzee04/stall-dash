// M0 spike: can a browser session key sign moves on the devnet-us ER?
// Runs on devnet with a fresh throwaway burner and session key each time.
//   1. base: sponsor pays spike_setup + create_session_v2 (burner and session sign)
//   2. base: delegate the run PDA to devnet-us
//   3. ER:   tap A (SessionTokenV2) and tap B (session on base profile), signed by the session key
//   4. ER:   two moves that must be rejected (unregistered key on A and on B)
//   5. ER:   settle = commit_and_undelegate, then wait for the base-layer commit
// Prints signatures with Explorer links and ER confirmation times.
import fs from "fs";
import path from "path";
import { AnchorProvider, Program, Wallet, BN, utils } from "@anchor-lang/core";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { GetCommitmentSignature, DELEGATION_PROGRAM_ID } from "@magicblock-labs/ephemeral-rollups-sdk";
import { ROOT, ER_VALIDATOR, baseTx, erTx, baseAddr, connections, loadKeypair, percentile, sleep, BASE_RPC, ER_RPC } from "./lib/env";
import { createSessionV2Ix, sessionTokenPda } from "./lib/session";

const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/stall_dash.json"), "utf8"));

async function main() {
  const { base, er } = connections();
  const sponsor = loadKeypair("sponsor");
  const provider = new AnchorProvider(base, new Wallet(sponsor), { commitment: "confirmed" });
  const program = new Program(idl, provider);
  const programId = program.programId;

  const burner = Keypair.generate();
  const session = Keypair.generate();
  const stranger = Keypair.generate();
  const [profile] = PublicKey.findProgramAddressSync([Buffer.from("sprofile"), burner.publicKey.toBuffer()], programId);
  const [run] = PublicKey.findProgramAddressSync([Buffer.from("srun"), burner.publicKey.toBuffer()], programId);
  const token = sessionTokenPda(programId, session.publicKey, burner.publicKey);

  console.log(`# Session-key spike, ${new Date().toISOString()}`);
  console.log(`base RPC ${BASE_RPC}\nER RPC   ${ER_RPC} (validator ${ER_VALIDATOR.toBase58()})`);
  console.log(`program  ${programId.toBase58()}`);
  console.log(`sponsor  ${sponsor.publicKey.toBase58()}`);
  console.log(`burner   ${burner.publicKey.toBase58()} (0 SOL)`);
  console.log(`session  ${session.publicKey.toBase58()} (0 SOL)`);
  console.log(`run PDA  ${run.toBase58()}\n`);

  // 1. Base-layer setup, sponsor pays.
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const setupIx = await program.methods
    .spikeSetup(session.publicKey, new BN(expiry))
    .accountsPartial({ sponsor: sponsor.publicKey, player: burner.publicKey, profile, run })
    .instruction();
  const sessionIx = createSessionV2Ix({
    targetProgram: programId,
    sessionSigner: session.publicKey,
    authority: burner.publicKey,
    feePayer: sponsor.publicKey,
    validUntil: expiry,
  });
  const setupSig = await sendBase(base, [setupIx, sessionIx], sponsor, [burner, session]);
  console.log(`1 setup + session token (base): ${baseTx(setupSig)}`);

  // 2. Delegate the run to devnet-us.
  const delegateIx = await program.methods
    .spikeDelegate(burner.publicKey)
    .accountsPartial({ payer: sponsor.publicKey, run })
    .remainingAccounts([{ pubkey: ER_VALIDATOR, isSigner: false, isWritable: false }])
    .instruction();
  const delegateSig = await sendBase(base, [delegateIx], sponsor, []);
  const owner = (await base.getAccountInfo(run))?.owner;
  console.log(`2 delegate (base): ${baseTx(delegateSig)}`);
  console.log(`  run owner on base now: ${owner?.toBase58()} ${owner?.equals(DELEGATION_PROGRAM_ID) ? "(Delegation Program)" : "(NOT delegated)"}`);

  // Wait until the ER serves the delegated run.
  for (let i = 0; i < 30; i++) {
    const info = await er.getAccountInfo(run);
    if (info?.owner.equals(programId)) break;
    await sleep(1000);
  }

  // 3. Session-signed ER moves.
  const times: number[] = [];
  const statusTimes: number[] = [];
  for (let i = 0; i < 10; i++) {
    const ixA = await program.methods.spikeTapA().accountsPartial({ signer: session.publicKey, run, sessionToken: token }).instruction();
    const a = await sendEr(er, ixA, session);
    times.push(a.ms);
    statusTimes.push(a.statusMs);
    if (i === 0) console.log(`3a tap A, SessionTokenV2 (ER): ${erTx(a.sig)}  ${a.ms} ms`);
    const ixB = await program.methods.spikeTapB().accountsPartial({ signer: session.publicKey, run, profile }).instruction();
    const b = await sendEr(er, ixB, session);
    times.push(b.ms);
    statusTimes.push(b.statusMs);
    if (i === 0) console.log(`3b tap B, profile session (ER): ${erTx(b.sig)}  ${b.ms} ms`);
  }
  console.log(`  ${times.length} session-signed ER moves from this Mac (Lagos -> devnet-us):`);
  console.log(`    send -> ER executed reply:    p50 ${percentile(times, 50)} ms, p95 ${percentile(times, 95)} ms`);
  console.log(`    send -> status "confirmed":   p50 ${percentile(statusTimes, 50)} ms, p95 ${percentile(statusTimes, 95)} ms`);

  // 4. Rejections: a key that is not the player and has no session.
  const badA = await program.methods.spikeTapA().accountsPartial({ signer: stranger.publicKey, run, sessionToken: null as any }).instruction();
  console.log(`4a stranger on A: ${await expectReject(er, badA, stranger)}`);
  const badB = await program.methods.spikeTapB().accountsPartial({ signer: stranger.publicKey, run, profile }).instruction();
  console.log(`4b stranger on B: ${await expectReject(er, badB, stranger)}`);

  // 5. Settle: commit and undelegate, signed by the session key.
  const settleIx = await program.methods.spikeSettle().accountsPartial({ payer: session.publicKey, run }).instruction();
  const settle = await sendEr(er, settleIx, session);
  console.log(`5 settle, commit_and_undelegate (ER): ${erTx(settle.sig)}  ${settle.ms} ms`);
  const commitSig = await GetCommitmentSignature(settle.sig, er);
  console.log(`  base-layer commit: ${baseTx(commitSig)}`);
  for (let i = 0; i < 60; i++) {
    const info = await base.getAccountInfo(run);
    if (info?.owner.equals(programId)) {
      const acc: any = (program.coder.accounts as any).decode("spikeRun", info.data);
      console.log(`  run back under program on base after ~${i}s: taps_a=${acc.tapsA} taps_b=${acc.tapsB} (expected 10 and 10)  ${baseAddr(run)}`);
      return;
    }
    await sleep(1000);
  }
  console.log("  run NOT back on base after 60 s");
}

async function sendBase(base: any, ixs: TransactionInstruction[], payer: Keypair, signers: Keypair[]) {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.publicKey;
  const { blockhash, lastValidBlockHeight } = await base.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(payer, ...signers);
  const sig = await base.sendRawTransaction(tx.serialize());
  const res = await base.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`base tx failed ${sig}: ${JSON.stringify(res.value.err)}`);
  return sig as string;
}

// Two timings per ER move, both measured from this machine:
//   ms       send -> the ER's reply. Without skipPreflight the ER executes the
//            transaction before it replies (ER FAQ), so this is "move processed".
//   statusMs send -> getSignatureStatuses reports "confirmed" (polled every 50 ms).
async function sendEr(er: any, ix: TransactionInstruction, signer: Keypair) {
  const tx = new Transaction().add(ix);
  tx.feePayer = signer.publicKey;
  const { blockhash } = await er.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(signer);
  const sig = utils.bytes.bs58.encode(tx.signature!);
  const t0 = performance.now();
  try {
    await er.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  } catch (e: any) {
    throw new Error(`ER tx failed ${sig} | ${String(e.message ?? e).split("\n")[0].slice(0, 160)}`);
  }
  const ms = Math.round(performance.now() - t0);
  for (let i = 0; i < 200; i++) {
    const { value } = await er.getSignatureStatuses([sig]);
    const st = value[0];
    if (st?.err) throw new Error(`ER tx failed ${sig} | ${JSON.stringify(st.err)}`);
    if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) {
      return { sig, ms, statusMs: Math.round(performance.now() - t0) };
    }
    await sleep(50);
  }
  throw new Error(`ER tx ${sig} not confirmed after polling`);
}

async function expectReject(er: any, ix: TransactionInstruction, signer: Keypair) {
  try {
    const { sig } = await sendEr(er, ix, signer);
    return `NOT rejected (BAD) ${erTx(sig)}`;
  } catch (e: any) {
    const msg = String(e.message ?? e);
    const sig = msg.match(/ER tx failed (\S+) \|/)?.[1];
    return `rejected as expected: ${msg.replace(/ER tx failed \S+ \| /, "")}${sig ? `\n     ${erTx(sig)}` : ""}`;
  }
}

main().catch((e) => {
  console.error("SPIKE FAILED:", e.message ?? e);
  if (e.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
