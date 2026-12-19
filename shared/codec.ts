// Minimal Borsh codec driven by the program's IDL (shared/idl/stall_dash.json,
// copied from target/idl by `npm run idl`). Builds instructions and decodes
// accounts without the Anchor client, so the browser bundle stays small.
import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import idlJson from "./idl/stall_dash.json";

export const idl: any = idlJson;
export const PROGRAM_ID = new PublicKey(idl.address);

type IdlType = string | { array: [IdlType, number] } | { vec: IdlType } | { option: IdlType } | { defined: { name: string } };

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

class Writer {
  bytes: number[] = [];
  write(type: IdlType, v: any): void {
    if (typeof type === "string") {
      switch (type) {
        case "bool": this.int(v ? 1 : 0, 1); return;
        case "u8": case "i8": this.int(v, 1); return;
        case "u16": case "i16": this.int(v, 2); return;
        case "u32": case "i32": this.int(v, 4); return;
        case "u64": case "i64": this.int(v, 8); return;
        case "pubkey": this.bytes.push(...new PublicKey(v).toBytes()); return;
      }
      throw new Error(`codec: cannot write ${type}`);
    }
    if ("array" in type) {
      const [inner, len] = type.array;
      for (let i = 0; i < len; i++) this.write(inner, v[i]);
      return;
    }
    if ("option" in type) {
      if (v === null || v === undefined) {
        this.bytes.push(0);
        return;
      }
      this.bytes.push(1);
      this.write(type.option, v);
      return;
    }
    throw new Error(`codec: cannot write ${JSON.stringify(type)}`);
  }
  private int(v: number | bigint, size: number) {
    let x = BigInt(v);
    if (x < 0n) x += 1n << BigInt(size * 8);
    for (let i = 0; i < size; i++) {
      this.bytes.push(Number(x & 0xffn));
      x >>= 8n;
    }
  }
}

class Reader {
  constructor(private d: Uint8Array, public o: number) {}
  read(type: IdlType): any {
    if (typeof type === "string") {
      switch (type) {
        case "bool": return this.d[this.o++] !== 0;
        case "u8": return this.d[this.o++];
        case "i8": return this.int(1, true);
        case "u16": return this.int(2, false);
        case "i16": return this.int(2, true);
        case "u32": return this.int(4, false);
        case "i32": return this.int(4, true);
        case "u64": return this.int(8, false);
        case "i64": return this.int(8, true);
        case "pubkey": {
          const k = new PublicKey(this.d.slice(this.o, this.o + 32));
          this.o += 32;
          return k;
        }
      }
      throw new Error(`codec: cannot read ${type}`);
    }
    if ("array" in type) {
      const [inner, len] = type.array;
      return Array.from({ length: len }, () => this.read(inner));
    }
    if ("vec" in type) {
      const len = this.int(4, false);
      return Array.from({ length: len }, () => this.read(type.vec));
    }
    if ("option" in type) return this.d[this.o++] ? this.read(type.option) : null;
    if ("defined" in type) return readStruct(this, type.defined.name);
    throw new Error(`codec: cannot read ${JSON.stringify(type)}`);
  }
  /** Little-endian integer as a JS number (all our values fit in 2^53). */
  private int(size: number, signed: boolean): number {
    let x = 0n;
    for (let i = size - 1; i >= 0; i--) x = (x << 8n) | BigInt(this.d[this.o + i]);
    this.o += size;
    if (signed && x >= 1n << BigInt(size * 8 - 1)) x -= 1n << BigInt(size * 8);
    return Number(x);
  }
}

function readStruct(r: Reader, name: string) {
  const t = idl.types.find((x: any) => x.name === name);
  if (!t) throw new Error(`codec: unknown type ${name}`);
  const out: any = {};
  for (const f of t.type.fields) out[camel(f.name)] = r.read(f.type);
  return out;
}

/** Builds an instruction by IDL name. Accounts are keyed by camelCase name;
 *  `null` for an optional account means "None"; fixed addresses come from the IDL. */
export function buildIx(
  name: string,
  accounts: Record<string, PublicKey | null | undefined>,
  args: Record<string, any> = {},
): TransactionInstruction {
  const def = idl.instructions.find((i: any) => i.name === name);
  if (!def) throw new Error(`codec: unknown instruction ${name}`);
  const keys = def.accounts.map((a: any) => {
    const given = accounts[camel(a.name)];
    if (given === null || (given === undefined && a.optional)) {
      // Anchor's encoding of None: the program id, read-only, not a signer.
      return { pubkey: PROGRAM_ID, isSigner: false, isWritable: false };
    }
    const pubkey = given ?? (a.address ? new PublicKey(a.address) : undefined);
    if (!pubkey) throw new Error(`codec: ${name} needs account ${a.name}`);
    return { pubkey, isSigner: !!a.signer, isWritable: !!a.writable };
  });
  const w = new Writer();
  w.bytes.push(...def.discriminator);
  for (const arg of def.args) w.write(arg.type, args[camel(arg.name)]);
  return new TransactionInstruction({ programId: PROGRAM_ID, keys, data: Buffer.from(w.bytes) });
}

/** Decodes a program account by IDL name ("Run", "Day", ...), fields in camelCase. */
export function decodeAccount<T = any>(name: string, data: Uint8Array): T {
  const acc = idl.accounts.find((a: any) => a.name === name);
  if (!acc) throw new Error(`codec: unknown account ${name}`);
  for (let i = 0; i < 8; i++) {
    if (data[i] !== acc.discriminator[i]) throw new Error(`codec: not a ${name} account`);
  }
  return readStruct(new Reader(data, 8), name) as T;
}

export type RunAccount = {
  version: number; player: PublicKey; day: number; nonce: number; seedSource: number; phase: number;
  seed: number[]; prices: number[]; demand: number[]; crowdSize: number; basket: number[]; stock: number[];
  plate: number; slots: number[]; cursor: number; stockCost: number; revenue: number; profit: number;
  served: number; skipped: number; binned: number; moveCount: number; createdAt: number; openedAt: number;
  settledAt: number; lastMoveAt: number; lastMoveSlot: number; finishFlags: number; bump: number;
};

export type DayAccount = {
  version: number; day: number; prevDay: number; seed: number[]; seedSource: number; fallbackFrom: number;
  requestCount: number; lastRequestAt: number; createdAt: number; seededAt: number; prices: number[]; priceRule: number;
  demand: number[]; crowdSize: number; runs: number; bump: number;
};

export type StallAccount = {
  version: number; player: PublicKey; nickname: number[]; lifetimeProfit: number; shifts: number;
  cosmetics: number; nonceDay: number; nextNonce: number; createdAt: number; bump: number;
  bestProfit: number; feedbackFun: number; feedbackClear: number; feedbackAgain: number; feedbackAt: number;
};

export type BoardEntry = {
  player: PublicKey; run: PublicKey; profit: number; served: number; moves: number; paceFlagged: boolean; verifiedAt: number;
};

export type BoardAccount = {
  version: number; day: number; seedSource: number; verifiedRuns: number; bump: number; entries: BoardEntry[];
};

export type ConfigAccount = {
  version: number; admin: PublicKey; sponsor: PublicKey; mint: PublicKey; paused: boolean;
  vrfDays: number[]; vrfDaysNext: number; bump: number; mintBump: number;
};

export type RunLogAccount = { run: PublicKey; len: number; bump: number; moves: number[] };
