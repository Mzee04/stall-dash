// Devnet end-to-end: one real Stall Dash shift, headless (M1).
//   1. Config and the STALL mint exist (created once by the admin)
//   2. today's Day has a seed: VRF request and callback, or the labelled fallback
//   3. a fresh burner key and session key (0 SOL each)
//   4. setup on Solana, sponsor pays: session token + Stall + Run + RunLog, then delegate Run and RunLog
//   5. Run and RunLog are owned by the Delegation Program on Solana; the ER serves them
//   6. buy the suggested basket on the ER, open the stall
//   7. serve for 60 s by the ER clock, with moves that must be rejected
//   8. settle: commit and undelegate; Run and RunLog are back under the program on Solana
//   9. check the committed state, and replay the move log with shared/game.ts
//  10. verify_run (same code as /api/finish): on-chain replay, STALL minted to the
//      player's token account, the run marked verified and on today's board
// Prints every signature with an Explorer link and the measured ER times.
import fs from "fs";
import path from "path";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { DELEGATION_PROGRAM_ID, GetCommitmentSignature } from "@magicblock-labs/ephemeral-rollups-sdk";
import { BASE_RPC, ER_RPC, ER_VALIDATOR, baseAddr, baseTx, connections, erTx, loadKeypair, percentile, sleep } from "./lib/env";
import { createSessionV2Ix, sessionTokenPda } from "../shared/session";
import {
  ErSender, PROGRAM_ID, SEED_SOURCE, configPda, dayPda, isProgramError, logPda, makeProgram, mintPda, runPda,
  sendBase, stallPda, utcDay, waitFor,
} from "./lib/stall";
import * as G from "../shared/game";
import { ensureDay } from "./lib/day";
import { FINISH, ataFor, boardPda } from "../shared/chain";
import { BoardAccount, RunAccount, decodeAccount } from "../shared/codec";

// server/sponsor.ts reads the sponsor key from the environment (kept in this process, never printed).
process.env.SPONSOR_SECRET_KEY ||= fs.readFileSync(path.join(__dirname, "..", "keys", "sponsor.json"), "utf8");


type Sig = { step: string; layer: "base" | "ER"; sig: string };
const sigs: Sig[] = [];
const failures: string[] = [];
const now = () => Date.now() / 1000;
const stamp = () => new Date().toISOString().slice(11, 19);

function record(step: string, layer: "base" | "ER", sig: string, extra = "") {
  sigs.push({ step, layer, sig });
  console.log(`[${stamp()}] ${step}${extra ? `  ${extra}` : ""}\n    ${layer === "base" ? baseTx(sig) : erTx(sig)}`);
}
function check(ok: boolean, what: string) {
  console.log(`    ${ok ? "OK  " : "FAIL"} ${what}`);
  if (!ok) failures.push(what);
}

async function main() {
  const { base, er } = connections();
  const sponsor = loadKeypair("sponsor");
  const program: any = makeProgram(base, sponsor);
  const erSend = new ErSender(er);
  const today = utcDay();

  console.log(`# Stall Dash devnet e2e, ${new Date().toISOString()}`);
  console.log(`base RPC ${BASE_RPC}\nER RPC   ${ER_RPC} (validator ${ER_VALIDATOR.toBase58()})`);
  console.log(`program  ${PROGRAM_ID.toBase58()}  ${baseAddr(PROGRAM_ID)}`);
  console.log(`sponsor  ${sponsor.publicKey.toBase58()}  ${(await base.getBalance(sponsor.publicKey)) / 1e9} SOL`);
  console.log(`day      ${today} (UTC)\n`);

  // 1. Config and mint ------------------------------------------------------
  const config = configPda();
  if (!(await base.getAccountInfo(config))) {
    const admin = loadKeypair("deployer");
    const ix = await program.methods
      .initConfig(sponsor.publicKey)
      .accountsPartial({ admin: admin.publicKey, config, mint: mintPda() })
      .instruction();
    record("1 init_config + STALL mint (base)", "base", await sendBase(base, [ix], admin));
  }
  const cfg = await program.account.config.fetch(config);
  console.log(`[${stamp()}] 1 Config ${config.toBase58()}, STALL mint ${cfg.mint.toBase58()}`);

  // 2. Today's market --------------------------------------------------------
  const dayKey = dayPda(today);
  const day = await ensureDay(program, base, sponsor, today, record);
  const seed: number[] = Array.from(day.seed);
  const prices: number[] = Array.from(day.prices);
  const demand: number[] = Array.from(day.demand);
  const source = SEED_SOURCE[day.seedSource];
  console.log(`\n    Today's market, day ${today}: seed source ${source.toUpperCase()}` +
    (day.seedSource === 2 ? ` (FALLBACK: reused ${day.fallbackFrom ? `VRF seed of day ${day.fallbackFrom}` : `fixed seed "${G.FIXED_FALLBACK_SEED}"`})` : ""));
  console.log(`    prices:  ${G.INGREDIENTS.map((n, i) => `${n} ${prices[i]}`).join(" | ")}`);
  console.log(`    crowd wants: ${G.topDishes(demand).map((d) => `${G.DISHES[d]} (${demand[d]})`).join(", ")}; crowd ${day.crowdSize} customers`);
  check(
    JSON.stringify(G.pricesFor(day.priceRule ?? 0, seed)) === JSON.stringify(prices) &&
      JSON.stringify(G.demand(seed)) === JSON.stringify(demand) &&
      G.crowdSize(seed) === day.crowdSize,
    "shared/game.ts derives the same prices, demand and crowd size as the program",
  );

  // 3. Fresh player keys ------------------------------------------------------
  const burner = Keypair.generate();
  const session = Keypair.generate();
  const stranger = Keypair.generate();
  const run = runPda(burner.publicKey, today, 0);
  const log = logPda(run);
  const token = sessionTokenPda(PROGRAM_ID, session.publicKey, burner.publicKey);
  console.log(`\n[${stamp()}] 3 burner ${burner.publicKey.toBase58()}, session key ${session.publicKey.toBase58()} (0 SOL each)`);
  console.log(`    Run ${run.toBase58()}  RunLog ${log.toBase58()}  SessionTokenV2 ${token.toBase58()}`);

  // 4. Setup on Solana, sponsor pays ------------------------------------------
  const sessionIx = createSessionV2Ix({
    targetProgram: PROGRAM_ID,
    sessionSigner: session.publicKey,
    authority: burner.publicKey,
    feePayer: sponsor.publicKey,
    validUntil: Math.floor(now()) + 3600,
  });
  const createIx = await program.methods
    .createRun(today, 0)
    .accountsPartial({ sponsor: sponsor.publicKey, player: burner.publicKey, config, day: dayKey, stall: stallPda(burner.publicKey), run, log })
    .instruction();
  record("4a create_session_v2 + create_run (base, sponsor pays)", "base",
    await sendBase(base, [sessionIx, createIx], sponsor, [burner, session]));
  const delegateIx = await program.methods
    .delegateRun(today, 0)
    .accountsPartial({ payer: sponsor.publicKey, player: burner.publicKey, run, log })
    .remainingAccounts([{ pubkey: ER_VALIDATOR, isSigner: false, isWritable: false }])
    .instruction();
  record("4b delegate_run: Run + RunLog to devnet-us (base)", "base", await sendBase(base, [delegateIx], sponsor, [burner]));

  // 5. Delegated --------------------------------------------------------------
  const runOwner = (await base.getAccountInfo(run))?.owner;
  const logOwner = (await base.getAccountInfo(log))?.owner;
  check(!!runOwner?.equals(DELEGATION_PROGRAM_ID) && !!logOwner?.equals(DELEGATION_PROGRAM_ID),
    "5 Run and RunLog owned by the Delegation Program on Solana");
  const t5 = Date.now();
  await waitFor("the ER to serve the run", async () => {
    const i = await er.getAccountInfo(run);
    return i?.owner.equals(PROGRAM_ID) ? i : undefined;
  }, 30);
  console.log(`    ER serves the run after ${((Date.now() - t5) / 1000).toFixed(1)} s`);

  // 6-7. Play on the ER --------------------------------------------------------
  const st = G.newRun(seed, prices, demand, day.crowdSize);
  const times: number[] = [];
  const rejected: { what: string; sig: string; error: string }[] = [];
  let firstSig = "";
  let resends = 0;

  const moveIx = (op: G.Op, seq: number, arg: number, signer: PublicKey, sessionToken: PublicKey | null): Promise<TransactionInstruction> => {
    const m = program.methods;
    const b =
      op === G.Op.BuyUp ? m.buyStock(seq, arg, true)
      : op === G.Op.BuyDown ? m.buyStock(seq, arg, false)
      : op === G.Op.Open ? m.openStall(seq)
      : op === G.Op.Add ? m.addIngredient(seq, arg)
      : op === G.Op.Serve ? m.serve(seq, arg)
      : op === G.Op.Bin ? m.bin(seq)
      : m.skip(seq, arg);
    return b.accountsPartial({ signer, run, log, sessionToken }).instruction();
  };

  const move = async (op: G.Op, arg: number) => {
    const r = await erSend.send(await moveIx(op, st.moves, arg, session.publicKey, token), session);
    resends += r.resends;
    if (r.ok) {
      times.push(r.ms);
      if (!firstSig) firstSig = r.sig;
      const mirror = G.applyMove(st, op, arg);
      if (mirror) failures.push(`mirror disagrees on ${G.OP_NAMES[op]} ${arg}: ${mirror}`);
    } else {
      rejected.push({ what: `${G.OP_NAMES[op]} ${arg} (unplanned)`, sig: r.sig, error: r.error });
      console.log(`    unplanned ${isProgramError(r.error) ? "rejection" : "send error"}: ${G.OP_NAMES[op]} ${arg}: ${r.error}  ${erTx(r.sig)}`);
      // The move may or may not have landed: take the ER's state as the truth.
      const acc: any = await waitFor("the run on the ER", async () => {
        const info = await er.getAccountInfo(run);
        return info ? program.coder.accounts.decode("run", info.data) : undefined;
      }, 30);
      syncFromChain(st, acc);
    }
    return r;
  };

  const expectReject = async (what: string, ix: TransactionInstruction, signer: Keypair, want: string) => {
    const r = await erSend.send(ix, signer);
    if (r.ok) {
      check(false, `${what} was ACCEPTED, expected ${want}`);
      return;
    }
    rejected.push({ what, sig: r.sig, error: r.error });
    check(r.error.endsWith(want), `${what}: rejected with ${r.error}`);
    console.log(`         ${erTx(r.sig)}`);
  };

  const basket = G.suggestedBasket(prices, demand);
  console.log(`\n[${stamp()}] 6 buying the suggested basket on the ER: ` +
    G.INGREDIENTS.map((n, i) => `${n} ${basket[i]}`).join(", "));
  for (let i = 0; i < 6; i++) for (let u = 0; u < basket[i]; u++) await move(G.Op.BuyUp, i);
  console.log(`    first ER move: ${erTx(firstSig)}`);
  console.log(`    bought ${basket.reduce((a, b) => a + b, 0)} units for ${st.stockCost} of ${G.BUDGET} coins in ${st.moves} moves`);
  const overBudget = basket.findIndex((u, i) => u < G.MAX_UNITS && st.stockCost + prices[i] > G.BUDGET);
  if (overBudget >= 0) {
    await expectReject(`buy over budget (${G.INGREDIENTS[overBudget]} at ${prices[overBudget]})`,
      await moveIx(G.Op.BuyUp, st.moves, overBudget, session.publicKey, token), session, "OverBudget");
  }

  const open = await move(G.Op.Open, 0);
  if (!open.ok) throw new Error(`open_stall failed: ${open.error}`);
  record("6 open_stall (ER)", "ER", open.sig, `${open.ms} ms`);
  const opened: any = await waitFor("the opened run on the ER", async () => {
    const info = await er.getAccountInfo(run);
    return info ? program.coder.accounts.decode("run", info.data) : undefined;
  }, 30);
  const openedAt = opened.openedAt.toNumber();
  check(JSON.stringify(Array.from(opened.slots)) === JSON.stringify(st.slots),
    `first three tickets match shared/game.ts: ${st.slots.map((d) => G.DISHES[d]).join(", ")}`);

  await expectReject("settle before 60 s", await program.methods.settle()
    .accountsPartial({ payer: session.publicKey, run, log }).instruction(), session, "ShiftNotOver");
  await expectReject("move signed by a stranger's key (no session token)",
    await moveIx(G.Op.Add, st.moves, 0, stranger.publicKey, null), stranger, "NotYourRun");

  console.log(`\n[${stamp()}] 7 serving until the ER clock reaches ${openedAt + G.SHIFT_SECONDS} (opened at ${openedAt})`);
  let invalidServeDone = false;
  while (now() < openedAt + G.SHIFT_SECONDS - 0.8 && st.moves < G.MAX_MOVES - 5) {
    const ready = [0, 1, 2]
      .filter((s) => st.slots[s] !== G.EMPTY_SLOT && G.canMake(st, st.slots[s]))
      .sort((a, b) => G.MENU_PRICES[st.slots[b]] - G.MENU_PRICES[st.slots[a]]);
    if (ready.length > 0) {
      const slot = ready[0];
      const dish = st.slots[slot];
      if (st.plate & ~G.RECIPES[dish]) await move(G.Op.Bin, 0);
      for (const ing of G.recipeIngredients(dish)) {
        if (!(st.plate & (1 << ing)) && now() < openedAt + G.SHIFT_SECONDS - 0.8) await move(G.Op.Add, ing);
      }
      if (st.plate === G.RECIPES[dish]) await move(G.Op.Serve, slot);
      if (!invalidServeDone && st.served >= 1 && st.plate === 0) {
        invalidServeDone = true;
        const s = st.slots.findIndex((d) => d !== G.EMPTY_SLOT);
        if (s >= 0) {
          await expectReject("serve with an empty plate", await moveIx(G.Op.Serve, st.moves, s, session.publicKey, token), session, "WrongPlate");
        }
      }
      continue;
    }
    const occupied = [0, 1, 2].filter((s) => st.slots[s] !== G.EMPTY_SLOT);
    const anyMakeable = [0, 1, 2, 3, 4, 5].some((d) => G.canMake(st, d));
    if (anyMakeable && occupied.length > 0) {
      await move(G.Op.Skip, occupied[0]);
      continue;
    }
    console.log(`    nothing left to serve (stock ${st.stock.join("/")}); waiting for the clock`);
    break;
  }
  console.log(`    served ${st.served}, skipped ${st.skipped}, binned ${st.binned}; revenue ${st.revenue}; ${st.moves} moves logged`);

  while (now() < openedAt + G.SHIFT_SECONDS + 1.5) await sleep(250);
  const lateSlot = Math.max(0, st.slots.findIndex((d) => d !== G.EMPTY_SLOT));
  await expectReject("serve after 60 s", await moveIx(G.Op.Serve, st.moves, lateSlot, session.publicKey, token), session, "ShiftOver");

  // 8. Settle ------------------------------------------------------------------
  const settleIx = await program.methods.settle().accountsPartial({ payer: session.publicKey, run, log }).instruction();
  let settle = await erSend.send(settleIx, session);
  for (let i = 0; !settle.ok && settle.error.endsWith("ShiftNotOver") && i < 5; i++) {
    await sleep(1000);
    settle = await erSend.send(settleIx, session);
  }
  if (!settle.ok) throw new Error(`settle failed: ${settle.error} ${erTx(settle.sig)}`);
  console.log("");
  record("8 settle: commit_and_undelegate Run + RunLog (ER)", "ER", settle.sig, `${settle.ms} ms`);
  const tCommit = Date.now();
  const commitSig = await GetCommitmentSignature(settle.sig, er);
  record("8 commit on Solana (base)", "base", commitSig, `${((Date.now() - tCommit) / 1000).toFixed(1)} s after settle`);
  const back = await waitFor("Run and RunLog back under the program on Solana", async () => {
    const [r, l] = await Promise.all([base.getAccountInfo(run), base.getAccountInfo(log)]);
    return r?.owner.equals(PROGRAM_ID) && l?.owner.equals(PROGRAM_ID) ? { r, l } : undefined;
  }, 90);
  check(true, `Run and RunLog owned by the program on Solana again, ${((Date.now() - tCommit) / 1000).toFixed(1)} s after settle`);

  // 9. Check the committed state -----------------------------------------------
  const fin: any = program.coder.accounts.decode("run", back.r.data);
  const fl: any = program.coder.accounts.decode("runLog", back.l.data);
  console.log(`\n[${stamp()}] 9 committed Run on Solana: phase ${fin.phase} (2 = settled), revenue ${fin.revenue}, stock cost ${fin.stockCost}, profit ${fin.profit}`);
  console.log(`    ${baseAddr(run)}`);
  check(fin.phase === 2, "Run is settled");
  check(fin.revenue === st.revenue && fin.stockCost === st.stockCost && fin.moveCount === st.moves,
    `revenue, stock cost and move count match what the script saw (${st.revenue}, ${st.stockCost}, ${st.moves})`);
  check(fin.profit === fin.revenue - fin.stockCost, `profit = revenue - stock cost = ${fin.profit}`);
  check(fl.len === fin.moveCount, `RunLog holds ${fl.len} moves`);

  const moves = G.unpackLog(fl.moves, fl.len);
  const replay = G.newRun(seed, prices, demand, day.crowdSize);
  const replayErr = moves.map((m) => G.applyMove(replay, m.op, m.arg)).find((e) => e);
  check(!replayErr && replay.revenue === fin.revenue && replay.stockCost === fin.stockCost &&
    replay.served === fin.served && replay.skipped === fin.skipped && replay.binned === fin.binned,
    `replaying the committed log gives the same result (revenue ${replay.revenue}, cost ${replay.stockCost}, served ${replay.served})`);
  const gaps = moves.slice(1).map((m) => m.dt / 10);
  console.log(`    log time gaps (from ER slots): median ${percentile(gaps, 50)} s, max ${Math.max(...gaps)} s, total ${gaps.reduce((a, b) => a + b, 0).toFixed(1)} s`);

  // 10. verify_run, STALL mint, board ---------------------------------------------
  const { finishRun } = await import("../server/sponsor");
  const shares = ataFor(burner.publicKey, mintPda());
  const balance = async () => Number((await base.getTokenAccountBalance(shares).catch(() => null))?.value.amount ?? 0);
  const before = await balance();
  const tVerify = Date.now();
  const f = await finishRun(run);
  console.log("");
  if (f.sig) record("10 verify_run: replay, mint STALL, update Stall and board (base, sponsor sends)", "base", f.sig, `${Date.now() - tVerify} ms`);
  check(f.status === "verified" && !f.already && !!f.sig, "verify_run accepted: the program's replay of the committed log matches");
  const minted = (await balance()) - before;
  check(minted === Math.max(fin.profit, 0), `STALL minted to the player's token account: ${minted} = max(profit ${fin.profit}, 0)`);
  console.log(`    ${baseAddr(shares)}`);
  const verified = decodeAccount<RunAccount>("Run", (await base.getAccountInfo(run))!.data);
  check((verified.finishFlags & FINISH.VERIFIED) !== 0, `Run marked verified${(verified.finishFlags & FINISH.PACE_FLAGGED) ? " (pace flagged: scripted taps)" : ""}`);
  const board = decodeAccount<BoardAccount>("Board", (await base.getAccountInfo(boardPda(today)))!.data);
  const onBoard = board.entries.findIndex((e) => e.run.equals(run));
  check(onBoard >= 0 || board.entries.length === 20,
    onBoard >= 0 ? `on today's board: rank ${onBoard + 1} of ${board.verifiedRuns} verified runs` : `today's board is full (20) and this run is outside it`);
  console.log(`    ${baseAddr(boardPda(today))}`);

  // Summary --------------------------------------------------------------------
  console.log(`\n## Summary`);
  console.log(`day ${today} seed: ${source}; profit ${fin.profit} (revenue ${fin.revenue} - stock cost ${fin.stockCost}); ${minted} STALL minted`);
  console.log(`ER moves accepted: ${times.length}; rejected: ${rejected.length}`);
  console.log(`ER move time, send -> executed reply (this Mac to devnet-us): p50 ${percentile(times, 50)} ms, p95 ${percentile(times, 95)} ms, n=${times.length}`);
  if (resends) console.log(`moves resent after a transport error (no reply from the ER): ${resends}`);
  console.log(`rejected moves (recorded on the ER):`);
  for (const r of rejected) console.log(`  ${r.what}: ${r.error}\n    ${erTx(r.sig)}`);
  console.log(`signatures:`);
  for (const s of sigs) console.log(`  [${s.layer}] ${s.step}\n    ${s.layer === "base" ? baseTx(s.sig) : erTx(s.sig)}`);
  console.log(failures.length ? `\nE2E FAILED: ${failures.join("; ")}` : `\nE2E PASSED`);
  if (failures.length) process.exit(1);
}


function syncFromChain(st: G.RunState, acc: any) {
  st.phase = (["buying", "open", "settled"] as const)[acc.phase];
  st.basket = Array.from(acc.basket);
  st.stock = Array.from(acc.stock);
  st.plate = acc.plate;
  st.slots = Array.from(acc.slots);
  st.cursor = acc.cursor;
  st.stockCost = acc.stockCost;
  st.revenue = acc.revenue;
  st.served = acc.served;
  st.skipped = acc.skipped;
  st.binned = acc.binned;
  st.moves = acc.moveCount;
}

main().catch((e) => {
  console.error("\nE2E FAILED:", e.message ?? e);
  if (e.logs) console.error(e.logs.join("\n"));
  process.exit(1);
});
