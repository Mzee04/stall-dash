// Offline check: shared/codec.ts encodes instructions and decodes accounts
// exactly like the Anchor client does. Run: npx ts-node tests/codec.test.ts
import assert from "assert";
import { BN, BorshCoder } from "@anchor-lang/core";
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildIx, decodeAccount, idl } from "../shared/codec";
import { runPda, logPda } from "../shared/chain";
import * as G from "../shared/game";

const coder = new BorshCoder(idl);
let checks = 0;

// Instructions: same bytes as Anchor for every move and settle.
const moves: [string, Record<string, any>][] = [
  ["buy_stock", { seq: 513, ingredient: 4, up: true }],
  ["buy_stock", { seq: 0, ingredient: 0, up: false }],
  ["open_stall", { seq: 40 }],
  ["add_ingredient", { seq: 199, ingredient: 5 }],
  ["serve", { seq: 7, slot: 2 }],
  ["bin", { seq: 65535 }],
  ["skip", { seq: 12, slot: 1 }],
  ["settle", {}],
];
const player = Keypair.generate().publicKey;
const run = runPda(player, 20261218, 3);
const log = logPda(run);
for (const [name, args] of moves) {
  const ix = buildIx(name, { signer: player, payer: player, run, log, sessionToken: null }, args);
  const anchorData = coder.instruction.encode(name, args);
  assert.deepStrictEqual(Buffer.from(ix.data), Buffer.from(anchorData), `${name} data`);
  checks++;
}
// Optional account None -> program id, read-only.
const ix = buildIx("serve", { signer: player, run, log, sessionToken: null }, { seq: 1, slot: 0 });
assert.ok(ix.keys[3].pubkey.equals(new PublicKey(idl.address)) && !ix.keys[3].isWritable && !ix.keys[3].isSigner);
assert.ok(ix.keys[0].isSigner && ix.keys[0].isWritable && ix.keys[1].isWritable && ix.keys[2].isWritable);
checks++;

// Accounts: Anchor encodes, the codec decodes the same values.
async function accounts() {
  const runObj = {
    version: 1, player, day: 20261218, nonce: 3, seedSource: 1, phase: 1,
    seed: Array.from({ length: 32 }, (_, i) => (i * 37) % 256), prices: [2, 3, 4, 5, 6, 8], demand: [1, 9, 3, 4, 5, 6],
    crowdSize: 47, basket: [1, 2, 3, 4, 5, 6], stock: [0, 1, 2, 3, 4, 5], plate: 0b100011, slots: [4, 255, 0], cursor: 9,
    stockCost: 99, revenue: 126, profit: -27, served: 15, skipped: 29, binned: 1, moveCount: 104,
    createdAt: new BN(1797543246), openedAt: new BN(1797543399), settledAt: new BN(0), lastMoveAt: new BN(1797543458),
    lastMoveSlot: new BN("534194584123"), finishFlags: 0, bump: 254, reserved: new Array(32).fill(0),
  };
  // A raw BorshCoder uses the IDL's snake_case field names.
  const snake = (o: Record<string, any>) =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()), v]));
  const data = await coder.accounts.encode("Run", snake(runObj));
  const r: any = decodeAccount("Run", data);
  for (const [k, v] of Object.entries(runObj)) {
    if (k === "reserved") continue;
    const want = v instanceof PublicKey ? v.toBase58() : BN.isBN(v) ? (v as BN).toNumber() : v;
    const got = r[k] instanceof PublicKey ? r[k].toBase58() : r[k];
    assert.deepStrictEqual(got, want, `Run.${k}`);
  }
  checks++;
  const logObj = { run, len: 3, bump: 255, moves: Array.from({ length: 400 }, (_, i) => i % 256) };
  const l: any = decodeAccount("RunLog", await coder.accounts.encode("RunLog", logObj));
  assert.ok(l.run.equals(run) && l.len === 3 && l.moves.length === 400 && l.moves[399] === 399 % 256);
  checks++;
  assert.throws(() => decodeAccount("Day", data), /not a Day account/);
  checks++;

  // Move log words round-trip through the TS mirror.
  for (const [op, arg, dt] of [[G.Op.Serve, 2, 25], [G.Op.BuyUp, 5, 1023], [G.Op.Skip, 0, 0]] as const) {
    const w = G.pack(op, arg, dt);
    assert.deepStrictEqual(G.unpackLog([w & 0xff, w >> 8], 1)[0], { op, arg, dt });
  }
  checks++;
  console.log(`codec.test: ${checks} checks passed`);
}

accounts().catch((e) => {
  console.error(e);
  process.exit(1);
});
