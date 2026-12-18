// One shift in the browser: sponsor setup, the ER move pipeline, the 60 s
// clock and settlement. Framework-free; React subscribes through `subscribe`.
//
// Moves are optimistic: a tap is checked against shared/game.ts, drawn at once,
// and sent to the ER straight away, without waiting for earlier moves to
// confirm. Sends use skipPreflight (the ER's preflight would check a move
// against the state before the previous one lands) and go out at least GAP_MS
// apart, which keeps them in order over the browser's single HTTP/2 connection
// (measured in traces/m2-pipeline-bench.log). Each move carries `seq`; the
// program applies a move only if seq == move_count, so moves apply strictly in
// tap order and the Run's move_count says exactly which ones landed. A move that
// still arrives early fails with BadSequence and is resent in order. The ER
// pushes each result over its WebSocket; that push is the confirmation time
// shown in the HUD. Any other rejection stops the pipeline, the state is
// reloaded from the ER (rolling back the optimistic UI) and the player sees why.
import { Buffer } from "buffer";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import * as G from "../../shared/game";
import { DayAccount, RunAccount, buildIx, decodeAccount, idl } from "../../shared/codec";
import {
  BASE_RPC_DEFAULT, ER_RPC_DEFAULT, PROGRAM_ID, dayPda, errorCode, errorMessage, errorName, mintPda, prevDay, utcDay,
} from "../../shared/chain";
import { ErSender } from "../../shared/er";
import { setupMessage } from "../../shared/session";
import { burnerKey, rememberSessionExpiry, rotateSession, saveRun, savedRun, sessionKey } from "./keys";

export const BASE_RPC: string = import.meta.env.VITE_BASE_RPC || BASE_RPC_DEFAULT;
export const ER_RPC: string = import.meta.env.VITE_ER_RPC || ER_RPC_DEFAULT;
const API: string = import.meta.env.VITE_API_BASE || "";

const GAP_MS = 50; // minimum spacing between ER sends, keeps arrival order
const ASK_AFTER_MS = 4000; // no push by then: ask for the signature status
const GIVE_UP_MS = 10_000; // still nothing: read move_count from the Run
const BAD_SEQUENCE = 7024;
const SHIFT_NOT_OVER = 7016;
const ACCOUNT_OWNED_BY_WRONG_PROGRAM = 3007; // Anchor: the run already left the ER
const SPONSOR_DOWN = "The stall sponsor is not answering, so a new stall can't open right now. Please try again in a few minutes.";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type Stage = "loading" | "seeding" | "connecting" | "ready" | "open" | "closing" | "settling" | "done" | "error";

type Move = {
  seq: number;
  op: G.Op;
  arg: number;
  status: "queued" | "sent" | "retry" | "ok" | "failed";
  tries: number;
  sig?: string;
  hash?: string;
  sentAt?: number;
  listener?: number;
};

export type Tick = { sig: string; label: string; ms: number; ok: boolean };

export type Results = {
  revenue: number;
  stockCost: number;
  profit: number;
  served: number;
  skipped: number;
  binned: number;
  moves: number;
  settleSig?: string;
  commitSig?: string;
  seedSource: number;
};

const OP_IX: Record<G.Op, string> = {
  [G.Op.BuyUp]: "buy_stock",
  [G.Op.BuyDown]: "buy_stock",
  [G.Op.Add]: "add_ingredient",
  [G.Op.Serve]: "serve",
  [G.Op.Bin]: "bin",
  [G.Op.Open]: "open_stall",
  [G.Op.Skip]: "skip",
};

export function moveLabel(op: G.Op, arg: number): string {
  switch (op) {
    case G.Op.BuyUp: return `buy ${G.INGREDIENTS[arg]}`;
    case G.Op.BuyDown: return `return ${G.INGREDIENTS[arg]}`;
    case G.Op.Add: return `add ${G.INGREDIENTS[arg]}`;
    case G.Op.Serve: return `serve #${arg + 1}`;
    case G.Op.Bin: return "bin";
    case G.Op.Open: return "open stall";
    case G.Op.Skip: return `skip #${arg + 1}`;
  }
}

const friendly = (name: string) => idl.errors.find((e: any) => e.name === name)?.msg ?? name;

export function fromChain(a: RunAccount): G.RunState {
  return {
    seed: a.seed, prices: a.prices, demand: a.demand, crowdSize: a.crowdSize,
    phase: (["buying", "open", "settled"] as const)[a.phase],
    basket: [...a.basket], stock: [...a.stock], plate: a.plate, slots: [...a.slots], cursor: a.cursor,
    stockCost: a.stockCost, revenue: a.revenue, served: a.served, skipped: a.skipped, binned: a.binned, moves: a.moveCount,
  };
}

export class Shift {
  readonly base = new Connection(BASE_RPC, "confirmed");
  readonly er = new Connection(ER_RPC, "confirmed");
  readonly sender = new ErSender(this.er);
  readonly burner = burnerKey();
  session = sessionKey();

  stage: Stage = "loading";
  status = "Opening today's market…";
  error?: string;
  dayId = utcDay();
  day?: DayAccount;
  yesterday?: DayAccount | null;
  seedSig?: string;
  fallbackInS?: number;
  run?: PublicKey;
  log?: PublicKey;
  token?: PublicKey;
  nonce = 0;
  setupSig?: string;
  st?: G.RunState;
  moves: Move[] = [];
  halted = false;
  okCount = 0;
  lastMs?: number;
  times: number[] = [];
  ticker: Tick[] = [];
  retries = 0;
  rejections = 0;
  deadline?: number;
  results?: Results;
  toast?: { text: string; at: number };
  shares?: number;
  version = 0;
  private listeners = new Set<() => void>();
  private closing = false;
  private hash?: string;
  private lastSendAt = 0;
  private pumpTimer?: ReturnType<typeof setTimeout>;
  private timers: ReturnType<typeof setInterval>[] = [];
  private accountSub?: number;
  private chainCount = 0;
  private resyncing = false;
  private warmSub?: number;
  private askQueue = new Set<Move>();
  private askTimer?: ReturnType<typeof setTimeout>;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getVersion = () => this.version;
  private emit() {
    this.version++;
    for (const l of this.listeners) l();
  }
  say(text: string) {
    this.toast = { text, at: Date.now() };
    this.emit();
  }

  /** Ready = the Run is delegated and the ER serves it. */
  get connected() {
    return ["ready", "open", "closing"].includes(this.stage);
  }

  get pending() {
    return this.moves.filter((m) => m.status === "queued" || m.status === "sent" || m.status === "retry").length;
  }

  // ---------------------------------------------------------------- start

  async start() {
    this.warmSocket();
    void this.loadDay();
    void this.loadShares();
    try {
      if (!(await this.resume())) await this.setup();
    } catch (e: any) {
      this.fail(e);
    }
  }

  private fail(e: any) {
    this.stage = "error";
    this.error = String(e?.message ?? e);
    this.emit();
  }

  async loadDay() {
    try {
      const [d, y] = await Promise.all([this.fetchBase<DayAccount>("Day", dayPda(this.dayId)), this.fetchBase<DayAccount>("Day", dayPda(prevDay(this.dayId)))]);
      this.yesterday = y && y.seedSource !== 0 ? y : null;
      if (d && d.seedSource !== 0) {
        this.day = d;
        if (!this.st) this.st = G.newRun(d.seed, d.prices, d.demand, d.crowdSize);
        void this.findSeedSig();
      }
      this.emit();
    } catch {
      /* the setup call below will retry */
    }
  }

  private async findSeedSig() {
    if (!this.day) return;
    try {
      const sigs = await this.base.getSignaturesForAddress(dayPda(this.dayId), { limit: 25 });
      const near = [...sigs].sort((a, b) => Math.abs((a.blockTime ?? 0) - this.day!.seededAt) - Math.abs((b.blockTime ?? 0) - this.day!.seededAt));
      for (const s of near.slice(0, 3)) {
        const tx = await this.base.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
        const logs = tx?.meta?.logMessages ?? [];
        if (logs.some((l) => l.includes("seeded by VRF") || l.includes("FALLBACK seed"))) {
          this.seedSig = s.signature;
          this.emit();
          return;
        }
      }
    } catch {
      /* link is a nice-to-have */
    }
  }

  async loadShares() {
    try {
      const res = await this.base.getParsedTokenAccountsByOwner(this.burner.publicKey, { mint: mintPda() });
      this.shares = res.value.reduce((s, a) => s + Number(a.account.data.parsed?.info?.tokenAmount?.uiAmount ?? 0), 0);
    } catch {
      this.shares = this.shares ?? 0;
    }
    this.emit();
  }

  private async fetchBase<T>(name: string, key: PublicKey): Promise<T | null> {
    const info = await this.base.getAccountInfo(key);
    return info ? decodeAccount<T>(name, info.data) : null;
  }

  /** Picks up a shift that was running when the page was reloaded. */
  private async resume(): Promise<boolean> {
    const saved = savedRun();
    if (!saved) return false;
    const run = new PublicKey(saved.run);
    if (saved.day !== this.dayId) {
      // Yesterday's unfinished shift: close it out in the background (the
      // program allows settling an abandoned or finished run) and start fresh.
      saveRun(null);
      const ix = buildIx("settle", { payer: this.session.key.publicKey, run, log: new PublicKey(saved.log) });
      void this.sender.send(ix, this.session.key).catch(() => undefined);
      return false;
    }
    const info = await this.er.getAccountInfo(run).catch(() => null);
    if (!info || !info.owner.equals(PROGRAM_ID)) {
      saveRun(null);
      return false;
    }
    const acc = decodeAccount<RunAccount>("Run", info.data);
    if (acc.phase === 2) {
      saveRun(null);
      return false;
    }
    this.run = run;
    this.log = new PublicKey(saved.log);
    this.token = new PublicKey(saved.token);
    this.nonce = saved.nonce;
    this.st = fromChain(acc);
    this.okCount = acc.moveCount;
    this.chainCount = acc.moveCount;
    this.goLive();
    if (acc.phase === 0) {
      this.stage = "ready";
      this.status = "";
    } else {
      this.deadline = acc.openedAt * 1000 + G.SHIFT_SECONDS * 1000;
      this.stage = "open";
      this.scheduleClose();
    }
    this.say("Welcome back: your shift was still running.");
    return true;
  }

  // ---------------------------------------------------------------- setup

  private async setup() {
    this.stage = this.day ? "connecting" : "seeding";
    this.status = this.day ? "Setting up your stall on Solana…" : "Drawing today's market with MagicBlock VRF…";
    this.emit();
    let unreachable = 0;
    let upstream = 0;
    for (let attempt = 0; attempt < 120; attempt++) {
      const ts = Math.floor(Date.now() / 1000);
      const player = this.burner.publicKey.toBase58();
      const session = this.session.key.publicKey.toBase58();
      const sig = bs58.encode(nacl.sign.detached(new TextEncoder().encode(setupMessage(player, session, ts)), this.burner.secretKey));
      let r: Response;
      try {
        r = await fetch(`${API}/api/setup`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ player, session, ts, sig }),
        });
      } catch {
        if (++unreachable >= 4) throw new Error(SPONSOR_DOWN);
        this.status = "Can't reach the stall sponsor. Retrying…";
        this.emit();
        await sleep(2000);
        continue;
      }
      const body = await r.json().catch(() => ({}));
      if (r.status === 502 && body.error === "upstream" && ++upstream <= 3) {
        this.status = "Solana devnet is slow to answer. Retrying…";
        this.emit();
        await sleep(1500 * upstream);
        continue;
      }
      if (r.status >= 500 && !body.message) {
        // No JSON from our function: a proxy or platform error, not the sponsor's answer.
        if (++unreachable >= 4) throw new Error(`${SPONSOR_DOWN} (HTTP ${r.status})`);
        this.status = "Can't reach the stall sponsor. Retrying…";
        this.emit();
        await sleep(2000);
        continue;
      }
      if (r.status === 202) {
        this.stage = "seeding";
        this.fallbackInS = body.fallbackInS;
        this.status = "MagicBlock VRF is drawing today's market…";
        this.emit();
        await sleep(2000);
        continue;
      }
      if (r.status === 409 && body.error === "session-expiring") {
        this.session = rotateSession();
        continue;
      }
      if (!r.ok) throw new Error(body.message ?? `The sponsor said no (HTTP ${r.status}).`);

      if (!this.day) await this.loadDay();
      this.run = new PublicKey(body.run);
      this.log = new PublicKey(body.log);
      this.token = new PublicKey(body.sessionToken);
      this.nonce = body.nonce;
      rememberSessionExpiry(body.sessionValidUntil);
      saveRun({ day: body.day, nonce: body.nonce, run: body.run, log: body.log, token: body.sessionToken });
      this.stage = "connecting";
      this.status = "Opening your stall on Solana…";
      this.emit();
      for (const b64 of body.txs as string[]) this.setupSig = await this.sendSetupTx(b64, body.lastValidBlockHeight);
      this.status = "Handing your stall to the Ephemeral Rollup…";
      this.emit();
      await this.until("the ER to pick up your stall", async () => {
        const info = await this.er.getAccountInfo(this.run!);
        return info?.owner.equals(PROGRAM_ID) ? true : undefined;
      }, 40);
      this.stage = "ready";
      this.status = "";
      this.chainCount = 0;
      this.goLive();
      this.emit();
      return;
    }
    throw new Error("Today's market is taking too long. Please reload in a minute.");
  }

  private async sendSetupTx(b64: string, lastValidBlockHeight: number): Promise<string> {
    const tx = Transaction.from(Buffer.from(b64, "base64"));
    const signers = [this.burner, this.session.key].filter((k) => tx.signatures.some((s) => s.publicKey.equals(k.publicKey)));
    tx.partialSign(...signers);
    const sig = await this.base.sendRawTransaction(tx.serialize());
    await this.until("Solana to confirm your stall", async () => {
      const st = (await this.base.getSignatureStatuses([sig])).value[0];
      if (st?.err) throw new Error(`Setup transaction failed: ${JSON.stringify(st.err)}`);
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return true;
      if ((await this.base.getBlockHeight()) > lastValidBlockHeight) throw new Error("Setup transaction expired. Reload to try again.");
      return undefined;
    }, 60, 500);
    return sig;
  }

  private async until<T>(what: string, fn: () => Promise<T | undefined>, seconds: number, every = 700): Promise<T> {
    const end = Date.now() + seconds * 1000;
    let last = "";
    while (Date.now() < end) {
      try {
        const v = await fn();
        if (v !== undefined) return v;
      } catch (e: any) {
        last = String(e?.message ?? e);
        if (/failed|expired/i.test(last)) throw e;
      }
      await sleep(every);
    }
    throw new Error(`Timed out waiting for ${what}.${last ? ` (${last})` : ""}`);
  }

  // ---------------------------------------------------------------- moves

  tap(op: G.Op, arg = 0) {
    if (!this.st) return;
    if (!["ready", "open"].includes(this.stage)) {
      if (["seeding", "connecting", "loading"].includes(this.stage)) this.say("Your stall is still being set up on Solana…");
      return;
    }
    if (this.stage === "open" && this.deadline && Date.now() > this.deadline - 250) return this.say("Time's up!");
    if (this.st.moves >= G.MAX_MOVES) {
      return this.say(`That's the ${G.MAX_MOVES}-move limit for one shift. The bell rings at 60 s.`);
    }
    const seq = this.st.moves;
    const err = G.applyMove(this.st, op, arg, true);
    if (err) return this.say(friendly(err));
    this.moves.push({ seq, op, arg, status: "queued", tries: 0 });
    if (op === G.Op.Open) {
      this.stage = "open";
      this.deadline = undefined; // set when the ER confirms the open
    }
    this.emit();
    this.pump();
  }

  /** Buys toward the suggested basket (returns first to free budget). */
  suggest() {
    if (!this.st || this.st.phase !== "buying") return;
    const target = G.suggestedBasket(this.st.prices, this.st.demand);
    for (let i = 0; i < 6; i++) while (this.st.basket[i] > target[i]) this.tap(G.Op.BuyDown, i);
    for (let i = 0; i < 6; i++) while (this.st.basket[i] < target[i] && this.st.stockCost + this.st.prices[i] <= G.BUDGET) this.tap(G.Op.BuyUp, i);
  }

  /** Opens the ER WebSocket at page load (it takes about 2 s to connect from
   *  far away), using a subscription to a signature that can never exist. */
  private warmSocket() {
    if (this.warmSub === undefined) this.warmSub = this.er.onSignature(bs58.encode(new Uint8Array(64)), () => undefined, "processed");
  }

  /** Keeps a fresh ER blockhash, a WebSocket subscription to the Run (so the
   *  UI reconciles from ER account updates) and a watchdog for silent moves. */
  private goLive() {
    this.stopLive();
    void this.refreshHash();
    this.timers.push(setInterval(() => void this.refreshHash(), 5000));
    this.timers.push(setInterval(() => void this.watchdog(), 1000));
    this.accountSub = this.er.onAccountChange(this.run!, (info) => {
      try {
        this.onRunAccount(decodeAccount<RunAccount>("Run", info.data));
      } catch {
        /* undelegated or closed: ignore */
      }
    }, "processed");
    if (this.warmSub !== undefined) void this.er.removeSignatureListener(this.warmSub).catch(() => undefined);
    this.warmSub = undefined;
  }

  private stopLive() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    if (this.accountSub !== undefined) void this.er.removeAccountChangeListener(this.accountSub).catch(() => undefined);
    this.accountSub = undefined;
  }

  private async refreshHash() {
    try {
      this.hash = (await this.er.getLatestBlockhash()).blockhash;
    } catch {
      /* keep the old one: ER blockhashes stay valid for well over 45 s */
    }
  }

  /** ER account update: move_count is the ground truth for which moves landed. */
  private onRunAccount(acc: RunAccount) {
    this.chainCount = Math.max(this.chainCount, acc.moveCount);
    const busy = this.moves.some((m) => m.status === "queued" || m.status === "sent" || m.status === "retry");
    if (!busy && !this.halted && acc.phase !== 2 && this.st && acc.moveCount === this.st.moves) {
      this.st = fromChain(acc); // nothing in flight: draw exactly what the chain has
      this.emit();
    }
  }

  private pump(): void {
    if (!["ready", "open"].includes(this.stage) || this.halted || this.resyncing || !this.run) return;
    const next = this.moves.find((m) => m.status === "retry" || m.status === "queued");
    if (!next) return;
    if (next.status === "retry") {
      // Resend only once every later move that is still out has answered,
      // and with a new blockhash (the failed copy is recorded on the ER).
      if (this.moves.some((m) => m.status === "sent" && m.seq > next.seq)) return;
      if (!this.hash || next.hash === this.hash) {
        void this.refreshHash().then(() => this.pump());
        return;
      }
      if (next.seq < this.chainCount) {
        // An earlier copy did land after all.
        this.landed(next, undefined, next.sig!);
        return this.pump();
      }
    }
    if (!this.hash) {
      void this.refreshHash().then(() => this.pump());
      return;
    }
    const wait = this.lastSendAt + GAP_MS - Date.now();
    if (wait > 0) {
      if (!this.pumpTimer) {
        this.pumpTimer = setTimeout(() => {
          this.pumpTimer = undefined;
          this.pump();
        }, wait);
      }
      return;
    }
    this.sendMove(next);
    this.pump(); // schedules the next one GAP_MS later
  }

  private moveIx(m: Move) {
    const args: Record<string, number | boolean> = { seq: m.seq };
    if (m.op === G.Op.BuyUp || m.op === G.Op.BuyDown) Object.assign(args, { ingredient: m.arg, up: m.op === G.Op.BuyUp });
    if (m.op === G.Op.Add) args.ingredient = m.arg;
    if (m.op === G.Op.Serve || m.op === G.Op.Skip) args.slot = m.arg;
    return buildIx(OP_IX[m.op], { signer: this.session.key.publicKey, run: this.run, log: this.log, sessionToken: this.token }, args);
  }

  /** Signs and sends synchronously in tap order; results arrive by push. */
  private sendMove(m: Move) {
    const tx = new Transaction().add(this.moveIx(m));
    tx.feePayer = this.session.key.publicKey;
    tx.recentBlockhash = this.hash!;
    tx.sign(this.session.key);
    const raw = tx.serialize();
    const sig = bs58.encode(tx.signature!);
    if (m.listener !== undefined) void this.er.removeSignatureListener(m.listener).catch(() => undefined);
    Object.assign(m, { status: "sent", sig, hash: this.hash, sentAt: performance.now(), tries: m.tries + 1 });
    this.lastSendAt = Date.now();
    m.listener = this.er.onSignature(sig, (res) => this.onResult(m, sig, res.err), "processed");
    void (async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await this.er.sendRawTransaction(raw, { skipPreflight: true });
          this.askSoon(m, sig);
          return;
        } catch (e: any) {
          const msg = String(e?.message ?? e);
          if (/already been processed/i.test(msg)) return;
          if (/blockhash not found/i.test(msg) && m.sig === sig && m.status === "sent") {
            m.status = "retry";
            this.retries++;
            return this.pump();
          }
          await sleep(300 * (attempt + 1)); // transport error: same bytes again
        }
      }
      // No answer from the ER at all: the watchdog settles it from the chain.
    })();
    this.emit();
  }

  private onResult(m: Move, sig: string, err: unknown) {
    if (m.sig !== sig || m.status !== "sent") return; // answer for an older copy
    m.listener = undefined;
    const ms = Math.round(performance.now() - m.sentAt!);
    if (!err) {
      this.landed(m, ms, sig);
    } else {
      const name = errorName(JSON.stringify(err));
      if (this.halted) {
        m.status = "failed"; // dropped: an earlier move was rejected
      } else if (errorCode(name) === BAD_SEQUENCE && m.tries < 6) {
        m.status = "retry"; // arrived before the move ahead of it
        this.retries++;
      } else {
        m.status = "failed";
        this.rejections++;
        this.ticker = [{ sig, label: `${moveLabel(m.op, m.arg)} rejected`, ms, ok: false }, ...this.ticker].slice(0, 6);
        if (this.stage === "ready" || this.stage === "open") {
          this.halted = true;
          this.say(`Rejected on-chain: ${errorMessage(name)}`);
        }
      }
    }
    this.afterResult();
  }

  private landed(m: Move, ms: number | undefined, sig: string) {
    m.status = "ok";
    this.okCount++;
    this.chainCount = Math.max(this.chainCount, m.seq + 1);
    if (ms !== undefined) {
      this.lastMs = ms;
      this.times.push(ms);
      this.ticker = [{ sig, label: moveLabel(m.op, m.arg), ms, ok: true }, ...this.ticker].slice(0, 6);
    }
    if (m.op === G.Op.Open) void this.onOpened(m.sentAt ? Date.now() - (performance.now() - m.sentAt) : Date.now(), Date.now());
  }

  private afterResult() {
    this.emit();
    if (this.halted && !this.moves.some((x) => x.status === "sent")) void this.resync();
    else this.pump();
  }

  /** The ER has replied to the send; if its push has not arrived 250 ms later
   *  (cold socket, dropped frame), ask for the status. Batched. */
  private askSoon(m: Move, sig: string) {
    if (m.sig !== sig || m.status !== "sent") return;
    this.askQueue.add(m);
    if (this.askTimer) return;
    this.askTimer = setTimeout(async () => {
      this.askTimer = undefined;
      const batch = [...this.askQueue].filter((x) => x.status === "sent");
      this.askQueue.clear();
      if (!batch.length) return;
      try {
        const sigs = batch.map((x) => x.sig!);
        const st = (await this.er.getSignatureStatuses(sigs)).value;
        batch.forEach((x, i) => {
          if (st[i]) this.onResult(x, sigs[i], st[i]!.err);
        });
      } catch {
        /* the watchdog will ask again */
      }
    }, 250);
  }

  /** Moves the ER has not answered: ask for their status, then go by move_count. */
  private async watchdog() {
    const now = performance.now();
    const silent = this.moves.filter((m) => m.status === "sent" && now - m.sentAt! > ASK_AFTER_MS);
    if (!silent.length) return;
    try {
      const sigs = silent.map((m) => m.sig!);
      const st = (await this.er.getSignatureStatuses(sigs)).value;
      silent.forEach((m, i) => {
        if (st[i]) this.onResult(m, sigs[i], st[i]!.err);
      });
      const lost = silent.filter((m) => m.status === "sent" && now - m.sentAt! > GIVE_UP_MS);
      if (lost.length) {
        const info = await this.er.getAccountInfo(this.run!);
        const count = info ? decodeAccount<RunAccount>("Run", info.data).moveCount : this.chainCount;
        this.chainCount = Math.max(this.chainCount, count);
        for (const m of lost) {
          if (m.status !== "sent") continue;
          if (m.seq < count) this.landed(m, undefined, m.sig!);
          else {
            m.status = "retry";
            this.retries++;
          }
        }
        this.afterResult();
      }
    } catch {
      /* try again next second */
    }
  }

  /** After a rejection: drop the moves that did not land and take the ER's
   *  state as the truth (this is the optimistic UI's rollback). */
  private async resync() {
    if (this.resyncing) return;
    this.resyncing = true;
    try {
      const acc = await this.until("the ER", async () => {
        const info = await this.er.getAccountInfo(this.run!);
        return info ? decodeAccount<RunAccount>("Run", info.data) : undefined;
      }, 20);
      this.moves = this.moves.filter((m) => m.status === "ok" || m.status === "failed");
      this.st = fromChain(acc);
      this.chainCount = acc.moveCount;
      if (acc.phase === 1 && this.stage === "ready") this.stage = "open";
      if (acc.phase === 0 && this.stage === "open") this.stage = "ready";
    } catch (e) {
      this.fail(e);
    } finally {
      this.halted = false;
      this.resyncing = false;
      this.emit();
      this.pump();
    }
  }

  private async onOpened(tSend: number, tReply: number) {
    try {
      const acc = await this.until("the opened stall", async () => {
        const info = await this.er.getAccountInfo(this.run!);
        const a = info ? decodeAccount<RunAccount>("Run", info.data) : undefined;
        return a && a.phase === 1 ? a : undefined;
      }, 15, 300);
      // The program's clock is the ER's, in whole seconds. Trust this device's
      // clock if it agrees with when the open ran; otherwise clamp to it.
      const byClock = acc.openedAt * 1000 + G.SHIFT_SECONDS * 1000;
      this.deadline = Math.min(Math.max(byClock, tSend + 59_000), tReply + 60_000);
    } catch {
      this.deadline = tReply + 59_000;
    }
    this.emit();
    this.scheduleClose();
  }

  private scheduleClose() {
    const wait = Math.max(0, (this.deadline ?? Date.now()) - Date.now());
    setTimeout(() => void this.close(), wait);
  }

  private async close() {
    if (this.closing) return;
    this.closing = true;
    this.stage = "closing";
    this.status = "Time! Closing the stall…";
    this.emit();
    // Let moves already on their way land, then settle once the ER clock has passed 60 s.
    for (let i = 0; i < 20 && this.moves.some((m) => m.status === "sent"); i++) await sleep(250);
    for (const m of this.moves) if (m.status === "queued" || m.status === "retry") m.status = "failed";
    await sleep(Math.max(0, (this.deadline ?? 0) + 1200 - Date.now()));
    try {
      await this.settle();
    } catch (e) {
      this.fail(e);
    }
  }

  private async settle() {
    this.stage = "settling";
    this.status = "Committing your shift to Solana…";
    this.emit();
    const ix = buildIx("settle", { payer: this.session.key.publicKey, run: this.run, log: this.log });
    let r = await this.sender.send(ix, this.session.key);
    for (let i = 0; !r.ok && errorCode(r.error) === SHIFT_NOT_OVER && i < 10; i++) {
      await sleep(1000);
      r = await this.sender.send(ix, this.session.key, true);
    }
    if (r.ok) {
      this.ticker = [{ sig: r.sig, label: "settle + commit", ms: r.ms, ok: true }, ...this.ticker].slice(0, 6);
    } else {
      // Another tab, a reload or the settle crank may have settled it first:
      // then the ER refuses this settle (3007: the run already left the ER)
      // and the commit reaches Solana within seconds. Wait for that before
      // calling it a failure.
      const settled = await this.until("the shift to land on Solana", async () => {
        const info = await this.base.getAccountInfo(this.run!);
        return info?.owner.equals(PROGRAM_ID) && decodeAccount<RunAccount>("Run", info.data).phase === 2 ? true : undefined;
      }, errorCode(r.error) === ACCOUNT_OWNED_BY_WRONG_PROGRAM ? 120 : 30, 1000).catch(() => false);
      if (!settled) throw new Error(`Settle failed: ${errorMessage(r.error)}`);
    }
    this.emit();
    const back = await this.until("the shift to land on Solana", async () => {
      const info = await this.base.getAccountInfo(this.run!);
      return info?.owner.equals(PROGRAM_ID) ? info : undefined;
    }, 120, 1000);
    const acc = decodeAccount<RunAccount>("Run", back.data);
    const sigs = await this.base.getSignaturesForAddress(this.run!, { limit: 1 }).catch(() => []);
    this.results = {
      revenue: acc.revenue, stockCost: acc.stockCost, profit: acc.profit, served: acc.served, skipped: acc.skipped,
      binned: acc.binned, moves: acc.moveCount, settleSig: r.ok ? r.sig : undefined, commitSig: sigs[0]?.signature, seedSource: acc.seedSource,
    };
    saveRun(null);
    this.stopLive();
    this.stage = "done";
    this.status = "";
    this.emit();
    void this.loadShares();
  }

  /** Bell -> next shift. */
  async again() {
    this.stopLive();
    this.dayId = utcDay();
    this.chainCount = 0;
    this.lastSendAt = 0;
    this.moves = [];
    this.ticker = [];
    this.times = [];
    this.okCount = 0;
    this.lastMs = undefined;
    this.retries = 0;
    this.rejections = 0;
    this.results = undefined;
    this.deadline = undefined;
    this.closing = false;
    this.run = undefined;
    this.st = this.day && this.day.day === this.dayId ? G.newRun(this.day.seed, this.day.prices, this.day.demand, this.day.crowdSize) : undefined;
    if (!this.st) {
      this.day = undefined;
      await this.loadDay();
    }
    try {
      await this.setup();
    } catch (e) {
      this.fail(e);
    }
  }
}
