// Stall Dash helpers for Node scripts: the Anchor client, base-layer sending and
// polling. Addresses, PDAs, the ER sender and error names live in shared/.
import { AnchorProvider, Program, Wallet } from "@anchor-lang/core";
import { Connection, Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import { idl } from "../../shared/codec";
import { sleep } from "./env";

export { idl };
export {
  PROGRAM_ID, SEED_SOURCE, configPda, dayPda, errorName, isProgramError, logPda, mintPda, runPda, stallPda, utcDay,
} from "../../shared/chain";
export { ErSender } from "../../shared/er";
export type { ErResult } from "../../shared/er";

export function makeProgram(base: Connection, payer: Keypair) {
  return new Program(idl, new AnchorProvider(base, new Wallet(payer), { commitment: "confirmed" }));
}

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
