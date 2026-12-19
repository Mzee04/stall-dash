// Server side of the sponsor: the devnet key that pays base-layer setup so
// players never need SOL or a wallet. Runs in Vercel functions (and in
// scripts/dev-api.ts locally). The key comes from the SPONSOR_SECRET_KEY
// environment variable and is never logged or sent to the client.
import type { IncomingMessage, ServerResponse } from "http";
import { AnchorProvider, Program, Wallet } from "@anchor-lang/core";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { BoardAccount, ConfigAccount, DayAccount, RunAccount, StallAccount, buildIx, decodeAccount, idl } from "../shared/codec";
import {
  BASE_RPC_DEFAULT, ER_VALIDATOR, FINISH, PROGRAM_ID, VRF_QUEUE, ataFor, boardPda, configPda, dayPda, logPda, mintPda, runPda,
  stallPda, utcDay,
} from "../shared/chain";

export const BASE_RPC = process.env.BASE_RPC || BASE_RPC_DEFAULT;

/** Fallback opens this long after the last VRF request (FALLBACK_AFTER_SECONDS in vrf.rs). */
export const FALLBACK_AFTER_S = 120;
const VRF_RETRY_S = 600;
const MAX_VRF_REQUESTS = 4;

let cached: { sponsor: Keypair; base: Connection; program: Program } | undefined;

export function context() {
  if (!cached) {
    const raw = process.env.SPONSOR_SECRET_KEY;
    if (!raw) throw new HttpError(503, "sponsor-missing", "The sponsor is not configured.");
    const sponsor = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
    const base = new Connection(BASE_RPC, "confirmed");
    const program = new Program(idl, new AnchorProvider(base, new Wallet(sponsor), { commitment: "confirmed" }));
    cached = { sponsor, base, program };
  }
  return cached;
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

export async function fetchDecoded<T>(base: Connection, name: string, key: PublicKey): Promise<T | null> {
  const info = await base.getAccountInfo(key, "confirmed");
  return info ? decodeAccount<T>(name, info.data) : null;
}

async function sendBySponsor(ixs: TransactionInstruction[]): Promise<string> {
  const { sponsor, base } = context();
  const tx = new Transaction().add(...ixs);
  tx.feePayer = sponsor.publicKey;
  const { blockhash, lastValidBlockHeight } = await base.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(sponsor);
  const sig = await base.sendRawTransaction(tx.serialize());
  const res = await base.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`transaction failed ${sig}: ${JSON.stringify(res.value.err)}`);
  return sig;
}

export type DayStatus =
  | { status: "ready"; day: DayAccount; action?: string; sig?: string }
  | { status: "seeding"; dayId: number; action?: string; sig?: string; fallbackInS: number };

/** Makes sure today's Day exists and has a seed: creates it and asks VRF,
 *  re-asks after 10 minutes, or switches to the visible fallback once VRF has
 *  had 2 minutes. Never draws randomness itself. */
export async function ensureDay(dayId = utcDay(), prefetched?: DayAccount | null): Promise<DayStatus> {
  const { sponsor, base, program } = context();
  const dayKey = dayPda(dayId);
  const now = Date.now() / 1000;
  const request = () =>
    program.methods
      .requestDaySeed(dayId)
      .accountsPartial({ payer: sponsor.publicKey, day: dayKey, config: configPda(), oracleQueue: VRF_QUEUE })
      .instruction();

  const day = prefetched !== undefined ? prefetched : await fetchDecoded<DayAccount>(base, "Day", dayKey);
  if (!day) {
    const create = await program.methods.createDay(dayId).accountsPartial({ payer: sponsor.publicKey, day: dayKey }).instruction();
    try {
      const sig = await sendBySponsor([create, await request()]);
      return { status: "seeding", dayId, action: "vrf-request-1", sig, fallbackInS: FALLBACK_AFTER_S };
    } catch (e) {
      // Two first-of-the-day setups at once: the other one created the Day
      // ("account already in use"). Carry on with that Day.
      const created = await fetchDecoded<DayAccount>(base, "Day", dayKey);
      if (!created) throw e;
      return ensureDay(dayId, created);
    }
  }
  if (day.seedSource !== 0) return { status: "ready", day };

  const since = day.requestCount > 0 ? day.lastRequestAt : day.createdAt;
  if (now >= since + FALLBACK_AFTER_S + 1) {
    const config = await fetchDecoded<ConfigAccount>(base, "Config", configPda());
    const earlier = (config?.vrfDays ?? []).filter((d) => d !== 0 && d < dayId);
    const src = earlier.length ? Math.max(...earlier) : 0;
    const ix = await program.methods
      .useFallbackSeed(dayId)
      .accountsPartial({ day: dayKey, config: configPda(), sourceDay: src ? dayPda(src) : (null as any) })
      .instruction();
    const sig = await sendBySponsor([ix]);
    const seeded = await fetchDecoded<DayAccount>(base, "Day", dayKey);
    return { status: "ready", day: seeded!, action: "fallback", sig };
  }
  if (day.requestCount === 0 || (day.requestCount < MAX_VRF_REQUESTS && now >= day.lastRequestAt + VRF_RETRY_S)) {
    const sig = await sendBySponsor([await request()]);
    return { status: "seeding", dayId, action: `vrf-request-${day.requestCount + 1}`, sig, fallbackInS: FALLBACK_AFTER_S };
  }
  return { status: "seeding", dayId, fallbackInS: Math.max(0, Math.ceil(since + FALLBACK_AFTER_S + 1 - now)) };
}

// ------------------------------------------------------------------ finish

export type FinishResult = {
  status: "verified";
  already: boolean;
  sig?: string;
  run: string;
  profit: number;
  shares: number;
  paceFlagged: boolean;
  rank: number | null;
  verifiedRuns: number;
  seedSource: number;
};

/** After settle: sends `verify_run` (replay, mint, Stall, board) as the sponsor.
 *  Safe to call twice: a run is verified once, later calls report the result. */
export async function finishRun(runKey: PublicKey): Promise<FinishResult> {
  const { sponsor, base } = context();
  const info = await base.getAccountInfo(runKey, "confirmed");
  if (!info) throw new HttpError(404, "no-run", "No such run on Solana.");
  if (!info.owner.equals(PROGRAM_ID)) {
    throw new HttpError(409, "not-back", "The run is still on the Ephemeral Rollup: settle it first.", { retry: true });
  }
  const run = decodeAccount<RunAccount>("Run", info.data);
  if (run.phase !== 2) throw new HttpError(409, "not-settled", "The shift has not been settled yet.", { retry: true });

  let sig: string | undefined;
  let already = (run.finishFlags & FINISH.VERIFIED) !== 0;
  let flags = run.finishFlags;
  if (!already) {
    const mint = mintPda();
    const ix = buildIx("verify_run", {
      payer: sponsor.publicKey, run: runKey, log: logPda(runKey), day: dayPda(run.day), config: configPda(),
      stall: stallPda(run.player), board: boardPda(run.day), mint, player: run.player, playerShares: ataFor(run.player, mint),
    });
    try {
      sig = await sendBySponsor([ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ix]);
    } catch (e) {
      // Someone else (the browser or the crank) may have verified it first.
      const again = await fetchDecoded<RunAccount>(base, "Run", runKey);
      if (!again || !(again.finishFlags & FINISH.VERIFIED)) throw e;
      already = true;
    }
    flags = (await fetchDecoded<RunAccount>(base, "Run", runKey))?.finishFlags ?? flags;
  }
  const board = await fetchDecoded<BoardAccount>(base, "Board", boardPda(run.day));
  const i = board ? board.entries.findIndex((e) => e.run.equals(runKey)) : -1;
  return {
    status: "verified", already, sig, run: runKey.toBase58(), profit: run.profit, shares: Math.max(run.profit, 0),
    paceFlagged: (flags & FINISH.PACE_FLAGGED) !== 0, rank: i >= 0 ? i + 1 : null,
    verifiedRuns: board?.verifiedRuns ?? 0, seedSource: run.seedSource,
  };
}

export { ER_VALIDATOR, configPda, dayPda, logPda, runPda, stallPda };
export type { ConfigAccount, DayAccount, StallAccount };

// ------------------------------------------------------------------ HTTP

export async function readJson(req: IncomingMessage & { body?: unknown }): Promise<any> {
  if (req.body !== undefined) return typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 8_192) throw new HttpError(413, "too-large", "Request too large.");
    chunks.push(c as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
}

export function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

export function fail(res: ServerResponse, e: unknown) {
  if (e instanceof HttpError) return send(res, e.status, { error: e.code, message: e.message, ...e.extra });
  // Log the message only; never the request body or any key material.
  console.error("api error:", (e as Error)?.message ?? e);
  return send(res, 502, { error: "upstream", message: "Solana devnet did not answer. Try again in a moment." });
}

export function clientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  return (Array.isArray(fwd) ? fwd[0] : fwd)?.split(",")[0].trim() || req.socket.remoteAddress || "unknown";
}

/** Best-effort limiter. Serverless instances do not share memory, so this
 *  slows down one client; the hard limits are the on-chain caps checked in setup. */
const hits = new Map<string, number[]>();
export function rateLimit(key: string, max: number, windowMs: number, message = "Too many new shifts from here. Wait a few minutes.") {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    throw new HttpError(429, "rate-limited", message, {
      retryAfterS: Math.ceil((windowMs - (now - list[0])) / 1000),
    });
  }
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5_000) hits.clear();
}
