// Addresses, PDAs and error names shared by scripts, the API and the browser.
import { PublicKey } from "@solana/web3.js";
import { PROGRAM_ID, idl } from "./codec";

export { PROGRAM_ID };

export const BASE_RPC_DEFAULT = "https://api.devnet.solana.com";
// devnet-us runs MagicBlock validator 2.0, which SDK 0.20.x requires.
export const ER_RPC_DEFAULT = "https://devnet-us.magicblock.app";
export const ER_VALIDATOR = new PublicKey("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd");
export const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
export const VRF_QUEUE = new PublicKey("Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh"); // vrf::consts::DEFAULT_QUEUE

const enc = new TextEncoder();
const u32le = (n: number) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
};
const pda = (seeds: Uint8Array[]) => PublicKey.findProgramAddressSync(seeds, PROGRAM_ID)[0];
export const configPda = () => pda([enc.encode("config")]);
export const mintPda = () => pda([enc.encode("mint")]);
export const dayPda = (day: number) => pda([enc.encode("day"), u32le(day)]);
export const stallPda = (player: PublicKey) => pda([enc.encode("stall"), player.toBytes()]);
export const runPda = (player: PublicKey, day: number, nonce: number) =>
  pda([enc.encode("run"), player.toBytes(), u32le(day), Uint8Array.of(nonce)]);
export const logPda = (run: PublicKey) => pda([enc.encode("log"), run.toBytes()]);
export const boardPda = (day: number) => pda([enc.encode("board"), u32le(day)]);

export const TOKEN_PROGRAM = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
export const ATA_PROGRAM = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
/** The owner's associated token account for a mint (classic SPL Token). */
export const ataFor = (owner: PublicKey, mint: PublicKey) =>
  PublicKey.findProgramAddressSync([owner.toBytes(), TOKEN_PROGRAM.toBytes(), mint.toBytes()], ATA_PROGRAM)[0];

/** Bits of Run.finishFlags (state.rs `finish`). */
export const FINISH = { VERIFIED: 1, PACE_FLAGGED: 2 } as const;

/** Stall upgrades (state.rs COSMETIC_PRICES), bought by burning STALL. */
export const COSMETICS = [
  { name: "Lanterns", price: 50 },
  { name: "Signboard", price: 120 },
  { name: "Awning colour", price: 250 },
] as const;

/** Nickname bytes from Stall.nickname (zero-padded ASCII). */
export const nicknameText = (bytes: number[]) => String.fromCharCode(...bytes.filter((b) => b !== 0));
export const NICKNAME_RE = /^[A-Za-z0-9._-][A-Za-z0-9 ._-]{0,15}$/;

/** yyyymmdd in UTC, as the program computes it. */
export function utcDay(ms = Date.now()): number {
  const d = new Date(ms);
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
}

/** The day before a yyyymmdd day, as yyyymmdd. */
export function prevDay(day: number): number {
  const d = new Date(Date.UTC(Math.floor(day / 10000), Math.floor(day / 100) % 100 - 1, day % 100));
  return utcDay(d.getTime() - 86_400_000);
}

export const SEED_SOURCE = ["pending", "VRF", "fallback"] as const;
export const PHASE = ["buying", "open", "settled"] as const;

export const baseTxUrl = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const erTxUrl = (sig: string, erRpc = ER_RPC_DEFAULT) =>
  `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=${encodeURIComponent(erRpc)}`;
export const baseAddrUrl = (a: PublicKey | string) => `https://explorer.solana.com/address/${a.toString()}?cluster=devnet`;
export const erAddrUrl = (a: PublicKey | string, erRpc = ER_RPC_DEFAULT) =>
  `https://explorer.solana.com/address/${a.toString()}?cluster=custom&customUrl=${encodeURIComponent(erRpc)}`;

const SESSION_ERRORS: Record<number, string> = {
  6000: "ValidityTooLong",
  6001: "InvalidToken",
  6002: "NoToken",
  6003: "InvalidAuthority",
};

/** Program error code from an RPC error or a status `err`, if any. */
export function errorCode(message: string): number | undefined {
  const named = message.match(/^(\d+) [A-Za-z]/)?.[1]; // already named by errorName()
  if (named) return Number(named);
  const hex = message.match(/custom program error: (0x[0-9a-fA-F]+)/)?.[1];
  const json = message.match(/"Custom":\s*(\d+)/)?.[1];
  return hex ? parseInt(hex, 16) : json ? Number(json) : undefined;
}

/** "custom program error: 0x1b6e" -> "7022 WrongPlate"; other errors -> first line. */
export function errorName(message: string): string {
  const code = errorCode(message);
  if (code === undefined) return message.split("\n")[0].slice(0, 160);
  const named = idl.errors.find((e: any) => e.code === code)?.name ?? SESSION_ERRORS[code];
  return `${code} ${named ?? "unknown"}`;
}

/** Plain-language message for a program error, for the UI. */
export function errorMessage(message: string): string {
  const code = errorCode(message);
  if (code === undefined) return "Network problem, trying again";
  return idl.errors.find((e: any) => e.code === code)?.msg ?? SESSION_ERRORS[code] ?? `Error ${code}`;
}

/** True for a program's own rejection, false for transport errors. */
export const isProgramError = (error: string) => /^\d+ /.test(error);
