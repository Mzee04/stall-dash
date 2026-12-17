// Stall Dash client helpers for scripts: PDAs, the Anchor program, sending to
// Solana and to the ER, and naming program errors. Prints public data only.
import fs from "fs";
import path from "path";
import { AnchorProvider, Program, Wallet, utils } from "@anchor-lang/core";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { ROOT, sleep } from "./env";

export const idl = JSON.parse(fs.readFileSync(path.join(ROOT, "target/idl/stall_dash.json"), "utf8"));
export const PROGRAM_ID = new PublicKey(idl.address);

export function makeProgram(base: Connection, payer: Keypair) {
  return new Program(idl, new AnchorProvider(base, new Wallet(payer), { commitment: "confirmed" }));
}

const u32le = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const pda = (seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const configPda = () => pda([Buffer.from("config")]);
export const mintPda = () => pda([Buffer.from("mint")]);
export const dayPda = (day: number) => pda([Buffer.from("day"), u32le(day)]);
export const stallPda = (player: PublicKey) => pda([Buffer.from("stall"), player.toBuffer()]);
export const runPda = (player: PublicKey, day: number, nonce: number) =>
  pda([Buffer.from("run"), player.toBuffer(), u32le(day), Buffer.from([nonce])]);
export const logPda = (run: PublicKey) => pda([Buffer.from("log"), run.toBuffer()]);

/** yyyymmdd in UTC, as the program computes it. */
export function utcDay(ms = Date.now()): number {
  const d = new Date(ms);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

export const SEED_SOURCE = ["pending", "VRF", "fallback"];

// ------------------------------------------------------------------ errors

const SESSION_ERRORS: Record<number, string> = {
  6000: "ValidityTooLong (session-keys)",
  6001: "InvalidToken (session-keys)",
  6002: "NoToken (session-keys)",
  6003: "InvalidAuthority (session-keys)",
};

/** "custom program error: 0x1b6e" -> "7022 WrongPlate". */
export function errorName(message: string): string {
  const hex = message.match(/custom program error: (0x[0-9a-fA-F]+)/)?.[1];
  const json = message.match(/"Custom":\s*(\d+)/)?.[1];
  const code = hex ? parseInt(hex, 16) : json ? Number(json) : undefined;
  if (code === undefined) return message.split("\n")[0].slice(0, 160);
  const named = idl.errors.find((e: any) => e.code === code)?.name ?? SESSION_ERRORS[code];
  return `${code} ${named ?? "unknown"}`;
}

// ------------------------------------------------------------------ sending

export async function sendBase(
  base: Connection,
  ixs: TransactionInstruction[],
  payer: Keypair,
  signers: Keypair[] = [],
): Promise<string> {
  const tx = new Transaction().add(...ixs);
  tx.feePayer = payer.publicKey;
  const { blockhash, lastValidBlockHeight } = await base.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  tx.sign(payer, ...signers);
  const sig = await base.sendRawTransaction(tx.serialize());
  const res = await base.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
  if (res.value.err) throw new Error(`base tx failed ${sig} | ${JSON.stringify(res.value.err)}`);
  return sig;
}

export type ErResult =
  | { ok: true; sig: string; ms: number; resends: number }
  | { ok: false; sig: string; ms: number; resends: number; error: string };

const transportError = (msg: string) =>
  !/custom program error|"Custom"|Program log|InstructionError/.test(msg) &&
  /fetch failed|ECONNRESET|ETIMEDOUT|socket|network|timeout|50[0-9]|429/i.test(msg);

/** Sends one ER transaction. Without skipPreflight the ER executes it before
 *  replying, so `ms` (send -> reply) is the time until the move is processed,
 *  and a rejected move comes back as an error (it is still recorded on the ER).
 *  On a transport error (no reply) it asks the ER for the signature's status
 *  and resends the same signed transaction: the signature cannot land twice,
 *  and each move's `seq` stops a double apply anyway. */
export class ErSender {
  private hash?: { value: string; at: number };
  constructor(private er: Connection) {}

  private async blockhash(fresh = false): Promise<string> {
    if (fresh || !this.hash || Date.now() - this.hash.at > 5_000) {
      for (let attempt = 0; ; attempt++) {
        try {
          this.hash = { value: (await this.er.getLatestBlockhash()).blockhash, at: Date.now() };
          break;
        } catch (e) {
          if (attempt >= 5) throw e;
          await sleep(300 * (attempt + 1));
        }
      }
    }
    return this.hash!.value;
  }

  private async status(sig: string): Promise<{ landed: boolean; error?: string }> {
    for (let i = 0; i < 6; i++) {
      try {
        const st = (await this.er.getSignatureStatuses([sig])).value[0];
        if (st) return { landed: true, error: st.err ? errorName(JSON.stringify(st.err)) : undefined };
      } catch {
        /* transport again: keep asking */
      }
      await sleep(500);
    }
    return { landed: false };
  }

  async send(ix: TransactionInstruction, signer: Keypair): Promise<ErResult> {
    const tx = new Transaction().add(ix);
    tx.feePayer = signer.publicKey;
    tx.recentBlockhash = await this.blockhash();
    tx.sign(signer);
    const raw = tx.serialize();
    const sig = utils.bytes.bs58.encode(tx.signature!);
    const t0 = performance.now();
    const ms = () => Math.round(performance.now() - t0);
    for (let resends = 0; ; resends++) {
      try {
        await this.er.sendRawTransaction(raw, { skipPreflight: false });
        return { ok: true, sig, ms: ms(), resends };
      } catch (e: any) {
        const msg = String(e?.message ?? e) + (e?.logs ? "\n" + e.logs.join("\n") : "");
        if (/blockhash not found/i.test(msg) && resends === 0) {
          // Stale cached blockhash: sign again with a fresh one.
          await this.blockhash(true);
          return this.send(ix, signer);
        }
        if (/already been processed/i.test(msg) || (transportError(msg) && resends < 3)) {
          const st = await this.status(sig);
          if (st.landed) {
            return st.error ? { ok: false, sig, ms: ms(), resends, error: st.error } : { ok: true, sig, ms: ms(), resends };
          }
          if (resends < 3) continue;
        }
        return { ok: false, sig, ms: ms(), resends, error: errorName(msg) };
      }
    }
  }
}

/** Polls every 500 ms. RPC errors (devnet drops a request now and then) count
 *  as "not yet" and are retried until the time runs out. */
export async function waitFor<T>(what: string, fn: () => Promise<T | undefined>, seconds: number): Promise<T> {
  let lastError = "";
  for (let i = 0; i < seconds * 2; i++) {
    try {
      const v = await fn();
      if (v !== undefined) return v;
    } catch (e: any) {
      lastError = String(e?.message ?? e).split("\n")[0];
    }
    await sleep(500);
  }
  throw new Error(`timed out after ${seconds}s waiting for ${what}${lastError ? ` (last RPC error: ${lastError})` : ""}`);
}

/** True for a program's own rejection, false for transport errors. */
export const isProgramError = (error: string) => /^\d+ /.test(error);
