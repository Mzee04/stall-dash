// POST /api/setup: the sponsor prepares a new shift for a player.
//
// The player's burner key signs a fresh message (player, session key, time),
// so nobody can ask for setups in someone else's name. The sponsor returns the
// setup transaction(s), already signed as fee payer; the browser adds the
// burner's and the session key's signatures and sends them itself. The
// transactions: register the session key (MagicBlock session keys), create the
// Stall if missing, create the Run and RunLog, delegate both to the ER.
//
// Limits: a best-effort per-IP rate limit, a per-player and a per-day shift cap
// read from chain, a sponsor floor balance, and the program's pause flag.
import type { IncomingMessage, ServerResponse } from "http";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { PROGRAM_ID, utcDay } from "../shared/chain";
import { MAX_SESSION_SECONDS, createSessionV2Ix, sessionTokenPda, setupMessage } from "../shared/session";
import {
  ConfigAccount, DayAccount, ER_VALIDATOR, HttpError, StallAccount, clientIp, configPda, context, dayPda, ensureDay, fail,
  fetchDecoded, logPda, rateLimit, readJson, runPda, send, stallPda,
} from "../server/sponsor";

const FLOOR_LAMPORTS = Number(process.env.SPONSOR_FLOOR_SOL ?? "0.15") * 1e9;
const DAILY_CAP = Number(process.env.DAILY_SHIFT_CAP ?? "300");
const PLAYER_CAP = Number(process.env.PLAYER_SHIFT_CAP ?? "40");
const MAX_TX_BYTES = 1232;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") throw new HttpError(405, "method", "Use POST.");
    const body = await readJson(req);
    let player: PublicKey, session: PublicKey;
    try {
      player = new PublicKey(String(body.player));
      session = new PublicKey(String(body.session));
    } catch {
      throw new HttpError(400, "bad-key", "Bad player or session key.");
    }
    const now = Date.now() / 1000;
    const ts = Number(body.ts);
    if (!Number.isFinite(ts) || Math.abs(now - ts) > 120) throw new HttpError(400, "stale", "Request too old: check the device clock.");
    let signature: Uint8Array;
    try {
      signature = bs58.decode(String(body.sig));
    } catch {
      throw new HttpError(400, "bad-signature", "Bad signature.");
    }
    const message = new TextEncoder().encode(setupMessage(player.toBase58(), session.toBase58(), ts));
    if (signature.length !== 64 || !nacl.sign.detached.verify(message, signature, player.toBytes())) {
      throw new HttpError(401, "bad-signature", "The burner key's signature does not match.");
    }
    rateLimit(`ip:${clientIp(req)}`, 15, 10 * 60_000);

    const { sponsor, base, program } = context();
    const dayId = utcDay();
    const token = sessionTokenPda(PROGRAM_ID, session, player);
    // Every read at once: one round trip to the RPC instead of six.
    const [config, balance, prefetchedDay, stall, tokenInfo, latest] = await Promise.all([
      fetchDecoded<ConfigAccount>(base, "Config", configPda()),
      base.getBalance(sponsor.publicKey, "confirmed"),
      fetchDecoded<DayAccount>(base, "Day", dayPda(dayId)),
      fetchDecoded<StallAccount>(base, "Stall", stallPda(player)),
      base.getAccountInfo(token, "confirmed"),
      base.getLatestBlockhash("confirmed"),
    ]);
    if (!config) throw new HttpError(503, "not-initialized", "The program is not set up yet.");
    if (config.paused) throw new HttpError(503, "paused", "The game is paused for a moment.");
    if (balance < FLOOR_LAMPORTS) throw new HttpError(503, "sponsor-low", "The sponsor is out of devnet SOL. Please try again later.");

    const dayStatus = await ensureDay(dayId, prefetchedDay);
    if (dayStatus.status === "seeding") {
      return send(res, 202, { status: "seeding", day: dayStatus.dayId, fallbackInS: dayStatus.fallbackInS, action: dayStatus.action, sig: dayStatus.sig });
    }
    const day = dayStatus.day;
    if (day.runs >= DAILY_CAP) throw new HttpError(429, "daily-cap", "Today's free shifts are used up. Come back tomorrow (UTC).");

    const nonce = stall && stall.nonceDay === day.day ? stall.nextNonce : 0;
    if (nonce >= PLAYER_CAP) throw new HttpError(429, "player-cap", `That's ${PLAYER_CAP} shifts today. Come back tomorrow (UTC).`);
    const run = runPda(player, day.day, nonce);
    const log = logPda(run);

    // Register the session key unless it already has a live token.
    const ixs: TransactionInstruction[] = [];
    let sessionValidUntil: number;
    if (tokenInfo) {
      sessionValidUntil = Number(new DataView(tokenInfo.data.buffer, tokenInfo.data.byteOffset).getBigInt64(136, true));
      if (sessionValidUntil < now + 600) {
        throw new HttpError(409, "session-expiring", "The session key is about to expire; make a new one.");
      }
    } else {
      sessionValidUntil = Math.floor(now) + MAX_SESSION_SECONDS - 300;
      ixs.push(createSessionV2Ix({
        targetProgram: PROGRAM_ID, sessionSigner: session, authority: player, feePayer: sponsor.publicKey, validUntil: sessionValidUntil,
      }));
    }
    ixs.push(await program.methods
      .createRun(day.day, nonce)
      .accountsPartial({ sponsor: sponsor.publicKey, player, config: configPda(), day: dayPda(day.day), stall: stallPda(player), run, log })
      .instruction());
    ixs.push(await program.methods
      .delegateRun(day.day, nonce)
      .accountsPartial({ payer: sponsor.publicKey, player, run, log })
      .remainingAccounts([{ pubkey: ER_VALIDATOR, isSigner: false, isWritable: false }])
      .instruction());

    const { blockhash, lastValidBlockHeight } = latest;
    const build = (list: TransactionInstruction[]) => {
      const tx = new Transaction({ feePayer: sponsor.publicKey, blockhash, lastValidBlockHeight }).add(...list);
      tx.partialSign(sponsor);
      return tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    };
    let txs: Buffer[];
    try {
      txs = [build(ixs)];
      if (txs[0].length > MAX_TX_BYTES) throw new Error("too large");
    } catch {
      // One transaction is too big: create first, then delegate.
      txs = [build(ixs.slice(0, -1)), build(ixs.slice(-1))];
    }

    return send(res, 200, {
      status: "ready",
      day: day.day,
      seedSource: day.seedSource,
      nonce,
      run: run.toBase58(),
      log: log.toBase58(),
      sessionToken: token.toBase58(),
      sessionValidUntil,
      lastValidBlockHeight,
      txs: txs.map((t) => t.toString("base64")),
    });
  } catch (e) {
    fail(res, e);
  }
}
