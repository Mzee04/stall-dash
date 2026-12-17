// Shared devnet helpers for scripts. Loads keypairs from keys/ (git-ignored)
// and never prints secret material: only public keys and signatures.
import fs from "fs";
import path from "path";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";

export const ROOT = path.resolve(__dirname, "..", "..");

export const BASE_RPC = process.env.BASE_RPC ?? "https://api.devnet.solana.com";
// devnet-us runs MagicBlock validator 2.0, which SDK 0.20.x requires.
export const ER_RPC = process.env.ER_RPC ?? "https://devnet-us.magicblock.app";
export const ER_VALIDATOR = new PublicKey("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd");

export function loadKeypair(name: string): Keypair {
  const file = path.join(ROOT, "keys", `${name}.json`);
  const bytes = Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")));
  return Keypair.fromSecretKey(bytes);
}

export function connections() {
  return {
    base: new Connection(BASE_RPC, "confirmed"),
    er: new Connection(ER_RPC, { commitment: "confirmed", wsEndpoint: ER_RPC.replace("https", "wss") }),
  };
}

export const baseTx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const erTx = (sig: string) =>
  `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=${encodeURIComponent(ER_RPC)}`;
export const baseAddr = (a: PublicKey | string) =>
  `https://explorer.solana.com/address/${a.toString()}?cluster=devnet`;

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
