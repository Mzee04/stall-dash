// The player's keys live in this browser only (localStorage): a burner key that
// owns the stall and its shares, and a session key that signs game moves.
// Both are devnet keys holding 0 SOL. No wallet, no popup.
import { Keypair } from "@solana/web3.js";

const BURNER = "stall-dash:burner";
const SESSION = "stall-dash:session";

function load(name: string): Keypair | null {
  try {
    const raw = localStorage.getItem(name);
    return raw ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw))) : null;
  } catch {
    return null;
  }
}

function store(name: string, k: Keypair) {
  localStorage.setItem(name, JSON.stringify(Array.from(k.secretKey)));
}

export function burnerKey(): Keypair {
  let k = load(BURNER);
  if (!k) {
    k = Keypair.generate();
    store(BURNER, k);
  }
  return k;
}

/** The session key and how long its on-chain token is valid (0 = not yet registered). */
export function sessionKey(): { key: Keypair; validUntil: number } {
  const k = load(SESSION);
  const validUntil = Number(localStorage.getItem(SESSION + ":until") ?? "0");
  if (k && (validUntil === 0 || validUntil > Date.now() / 1000 + 3600)) return { key: k, validUntil };
  return rotateSession();
}

export function rotateSession(): { key: Keypair; validUntil: number } {
  const k = Keypair.generate();
  store(SESSION, k);
  localStorage.setItem(SESSION + ":until", "0");
  return { key: k, validUntil: 0 };
}

export function rememberSessionExpiry(validUntil: number) {
  localStorage.setItem(SESSION + ":until", String(validUntil));
}

export type SavedRun = { day: number; nonce: number; run: string; log: string; token: string; setupSig?: string };
const RUN = "stall-dash:run";
export const savedRun = (): SavedRun | null => {
  try {
    return JSON.parse(localStorage.getItem(RUN) ?? "null");
  } catch {
    return null;
  }
};
export const saveRun = (r: SavedRun | null) =>
  r ? localStorage.setItem(RUN, JSON.stringify(r)) : localStorage.removeItem(RUN);
