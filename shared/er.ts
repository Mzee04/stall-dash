// Sending transactions to the Ephemeral Rollup, from Node or the browser.
import bs58 from "bs58";
import { Connection, Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import { errorName } from "./chain";

export type ErResult =
  | { ok: true; sig: string; ms: number; resends: number }
  | { ok: false; sig: string; ms: number; resends: number; error: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const transportError = (msg: string) =>
  !/custom program error|"Custom"|Program log|InstructionError/.test(msg) &&
  /fetch failed|failed to fetch|ECONNRESET|ETIMEDOUT|socket|network|timeout|load failed|50[0-9]|429/i.test(msg);

/** Sends one ER transaction. Without skipPreflight the ER executes it before
 *  replying, so `ms` (send -> reply) is the time until the move is processed,
 *  and a rejected move comes back as an error (it is still recorded on the ER).
 *  On a transport error (no reply) it asks the ER for the signature's status
 *  and resends the same signed transaction: the signature cannot land twice,
 *  and each move's `seq` stops a double apply anyway. */
export class ErSender {
  private hash?: { value: string; at: number };
  constructor(public er: Connection) {}

  async blockhash(fresh = false): Promise<string> {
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

  /** `fresh` forces a new blockhash, so a retried move gets a new signature. */
  async send(ix: TransactionInstruction, signer: Keypair, fresh = false): Promise<ErResult> {
    const tx = new Transaction().add(ix);
    tx.feePayer = signer.publicKey;
    tx.recentBlockhash = await this.blockhash(fresh);
    tx.sign(signer);
    const raw = tx.serialize();
    const sig = bs58.encode(tx.signature!);
    const t0 = performance.now();
    const ms = () => Math.round(performance.now() - t0);
    for (let resends = 0; ; resends++) {
      try {
        await this.er.sendRawTransaction(raw, { skipPreflight: false });
        return { ok: true, sig, ms: ms(), resends };
      } catch (e: any) {
        const msg = String(e?.message ?? e) + (e?.logs ? "\n" + e.logs.join("\n") : "");
        if (/blockhash not found/i.test(msg) && resends === 0 && !fresh) {
          return this.send(ix, signer, true); // stale cached blockhash: sign again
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
