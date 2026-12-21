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
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import * as G from "../../shared/game";
import {
  BoardAccount, ConfigAccount, DayAccount, RunAccount, RunLogAccount, StallAccount, buildIx, decodeAccount, idl,
} from "../../shared/codec";
import {
  BASE_RPC_DEFAULT, ER_RPC_DEFAULT, PROGRAM_ID, ataFor, boardPda, configPda, dayPda, errorCode, errorMessage, errorName, logPda,
  mintPda, nicknameText, prevDay, stallPda, utcDay,
} from "../../shared/chain";
import { tokenAmount } from "../../shared/token";
import { ErSender } from "../../shared/er";
import { setupMessage } from "../../shared/session";
import { burnerKey, rememberSessionExpiry, rotateSession, saveRun, savedRun, sessionKey } from "./keys";
import { playBellSound, playServeSound } from "./sound";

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

/** What /api/finish answers (server/sponsor.ts FinishResult). */
export type Finish = {
  already: boolean;
  sig?: string;
  profit: number;
  shares: number;
  paceFlagged: boolean;
  rank: number | null;
  verifiedRuns: number;
};

/** One "Try to break it" attempt: what was sent and what the program said. */
export type Attempt = { label: string; busy?: boolean; rejected?: boolean; error?: string; sig?: string; layer?: "er" | "base"; note?: string };

export type BoardRow = BoardAccount["entries"][number] & { name: string };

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
  vrfRequestSig?: string;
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
  finish?: Finish;
  finishError?: string;
  board?: BoardAccount;
  boardRows: BoardRow[] = [];
  boardFallbackDay?: number;
  serveFx?: { slot: number; amount: number; id: number };
  stall?: StallAccount;
  attempts: Record<string, Attempt> = {};
  recheck?: { busy?: boolean; ok?: boolean; line?: string };
  lastRun?: PublicKey;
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
    void this.loadStall();
    void this.loadBoard();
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

  /** The VRF callback (or fallback) and the last VRF request for today's Day,
   *  found by time: every setup and verify also touches the Day. */
  private async findSeedSig() {
    const d = this.day;
    if (!d) return;
    try {
      const sigs = await this.base.getSignaturesForAddress(dayPda(this.dayId), { limit: 1000 });
      const find = async (at: number, mark: RegExp) => {
        const near = sigs.filter((s) => !s.err && Math.abs((s.blockTime ?? 0) - at) <= 20)
          .sort((a, b) => Math.abs((a.blockTime ?? 0) - at) - Math.abs((b.blockTime ?? 0) - at));
        for (const s of near.slice(0, 4)) {
          const tx = await this.base.getTransaction(s.signature, { maxSupportedTransactionVersion: 0 });
          if ((tx?.meta?.logMessages ?? []).some((l) => mark.test(l))) return s.signature;
        }
        return undefined;
      };
      this.seedSig = await find(d.seededAt, /seeded by VRF|FALLBACK seed/);
      if (d.requestCount > 0) this.vrfRequestSig = await find(d.lastRequestAt, /VRF request \d+ for day/);
      this.emit();
    } catch {
      /* links are a nice-to-have */
    }
  }

  async loadShares() {
    try {
      const info = await this.base.getAccountInfo(ataFor(this.burner.publicKey, mintPda()));
      this.shares = info ? tokenAmount(info.data) : 0;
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
    this.setupSig = saved.setupSig;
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
    // "seeding" only once the sponsor says today's market is still being drawn.
    this.stage = "connecting";
    this.status = "Setting up your stall on Solana…";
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
      saveRun({ day: body.day, nonce: body.nonce, run: body.run, log: body.log, token: body.sessionToken, setupSig: this.setupSig });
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
    const servedDish = op === G.Op.Serve ? this.st.slots[arg] : undefined;
    const err = G.applyMove(this.st, op, arg, true);
    if (err) return this.say(friendly(err));
    if (op === G.Op.Serve && servedDish !== undefined && servedDish !== G.EMPTY_SLOT) {
      const amount = G.MENU_PRICES[servedDish];
      this.serveFx = { slot: arg, amount, id: Date.now() };
      playServeSound(amount);
    }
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
    playBellSound();
    this.status = "Time! Closing the stall…";
    this.emit();
    // Let moves already on their way land, then settle once the ER clock has passed 60 s.
    for (let i = 0; i < 20 && this.moves.some((m) => m.status === "sent"); i++) await sleep(250);
    for (const m of this.moves) if (m.status === "queued" || m.status === "retry") m.status = "failed";
    await sleep(Math.max(0, (this.deadline ?? 0) + 1200 - Date.now()));
    await this.lateServe();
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
    this.lastRun = this.run;
    this.stopLive();
    this.stage = "done";
    this.status = "";
    this.emit();
    void this.finishRun();
  }

  // ---------------------------------------------------------------- after the bell

  /** The sponsor sends verify_run: replay, mint, Stall, board. */
  async finishRun() {
    const run = this.lastRun;
    if (!run) return;
    this.finishError = undefined;
    this.emit();
    for (let i = 0; i < 8; i++) {
      try {
        const res = await fetch(`${API}/api/finish`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ run: run.toBase58() }) });
        const body = await res.json().catch(() => ({}));
        if (res.ok) {
          this.finish = body;
          break;
        }
        if (!body.retry && res.status !== 502) throw new Error(body.message ?? `HTTP ${res.status}`);
      } catch (e: any) {
        if (i === 7) this.finishError = String(e?.message ?? e);
      }
      await sleep(1500 + i * 500);
    }
    if (!this.finish && !this.finishError) this.finishError = "The sponsor did not answer; the finish crank will verify this run later.";
    this.emit();
    await Promise.all([this.loadShares(), this.loadBoard(), this.loadStall()]);
  }

  async loadBoard(day = this.dayId) {
    try {
      let b = await this.fetchBase<BoardAccount>("Board", boardPda(day));
      let fallbackDay: number | undefined;
      if (!b || b.entries.length === 0) {
        const prev = prevDay(day);
        const yb = await this.fetchBase<BoardAccount>("Board", boardPda(prev));
        if (yb && yb.entries.length > 0) {
          b = yb;
          fallbackDay = prev;
        }
      }
      this.board = b ?? undefined;
      this.boardFallbackDay = fallbackDay;
      const entries = b?.entries ?? [];
      const stalls = entries.length ? await this.base.getMultipleAccountsInfo(entries.map((e) => stallPda(e.player))) : [];
      this.boardRows = entries.map((e, i) => {
        const s = stalls[i] ? decodeAccount<StallAccount>("Stall", stalls[i]!.data) : undefined;
        const name = s ? nicknameText(s.nickname) : "";
        return { ...e, name: name || `${e.player.toBase58().slice(0, 4)}…${e.player.toBase58().slice(-4)}` };
      });
      this.emit();
    } catch {
      /* the board is a read; try again on the next bell */
    }
  }

  async loadStall() {
    try {
      this.stall = (await this.fetchBase<StallAccount>("Stall", stallPda(this.burner.publicKey))) ?? undefined;
      this.emit();
    } catch {
      /* shown as unknown */
    }
  }

  get nickname() {
    return this.stall ? nicknameText(this.stall.nickname) : "";
  }

  /** Burner-signed base-layer action; the sponsor builds it and pays the fee. */
  async playerAction(body: Record<string, unknown>): Promise<string> {
    const res = await fetch(`${API}/api/player`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, player: this.burner.publicKey.toBase58() }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.message ?? `HTTP ${res.status}`);
    const tx = Transaction.from(Buffer.from(out.tx, "base64"));
    // Only sign what we asked for: the sponsor pays, the burner authorizes.
    if (!tx.feePayer || tx.feePayer.equals(this.burner.publicKey)) throw new Error("Unexpected transaction from the sponsor.");
    tx.partialSign(this.burner);
    let sig: string;
    try {
      sig = await this.base.sendRawTransaction(tx.serialize());
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      // A program refusal reads as "7032 NotEnoughShares: Not enough Stall Shares".
      throw new Error(errorCode(msg) !== undefined ? `${errorName(msg)}: ${errorMessage(msg)}` : msg.split("\n")[0]);
    }
    const conf = await this.base.confirmTransaction({ signature: sig, blockhash: tx.recentBlockhash!, lastValidBlockHeight: out.lastValidBlockHeight }, "confirmed");
    if (conf.value.err) throw new Error(`Rejected on Solana: ${JSON.stringify(conf.value.err)} (${sig})`);
    await Promise.all([this.loadShares(), this.loadStall()]);
    return sig;
  }

  /** "Re-check this run": the program replays the log again, as a free simulation. */
  async recheckRun() {
    const run = this.lastRun;
    if (!run) return;
    this.recheck = { busy: true };
    this.emit();
    try {
      const acc = await this.fetchBase<RunAccount>("Run", run);
      const config = await this.fetchBase<ConfigAccount>("Config", configPda());
      const tx = new Transaction().add(buildIx("check_run", { run, log: logPda(run), day: dayPda(acc!.day) }));
      tx.feePayer = config!.sponsor; // a simulation checks no signature and pays nothing
      tx.recentBlockhash = (await this.base.getLatestBlockhash()).blockhash;
      const sim = await this.base.simulateTransaction(tx);
      const line = (sim.value.logs ?? []).find((l) => /Replay (OK|mismatch)/.test(l))?.replace("Program log: ", "");
      this.recheck = { ok: !sim.value.err, line: line ?? (sim.value.err ? JSON.stringify(sim.value.err) : "no answer") };
    } catch (e: any) {
      this.recheck = { ok: false, line: String(e?.message ?? e) };
    }
    this.emit();
  }

  /** Log of the run, for the Verify panel's in-browser replay. */
  async replayHere() {
    const run = this.lastRun;
    if (!run) return undefined;
    const [ri, li] = await this.base.getMultipleAccountsInfo([run, logPda(run)]);
    if (!ri || !li) return undefined;
    const r = decodeAccount<RunAccount>("Run", ri.data);
    const l = decodeAccount<RunLogAccount>("RunLog", li.data);
    return { run: r, replay: G.replayLog(r.seed, r.prices, r.demand, r.crowdSize, G.unpackLog(l.moves, l.len)) };
  }

  // ---------------------------------------------------------------- try to break it

  private setAttempt(key: string, a: Attempt) {
    this.attempts = { ...this.attempts, [key]: a };
    this.emit();
  }

  /** Sends a move the program must refuse, straight to the ER (skipPreflight so
   *  it lands as a failed transaction with a signature), and reports the error. */
  private async sendRejected(key: string, label: string, ixs: TransactionInstruction[], signer: Keypair) {
    this.setAttempt(key, { label, busy: true, layer: "er" });
    try {
      const tx = new Transaction().add(...ixs);
      tx.feePayer = signer.publicKey;
      tx.recentBlockhash = (await this.er.getLatestBlockhash()).blockhash;
      tx.sign(signer);
      const sig = await this.er.sendRawTransaction(tx.serialize(), { skipPreflight: true });
      let err: unknown;
      for (let i = 0; i < 20; i++) {
        const st = (await this.er.getSignatureStatuses([sig])).value[0];
        if (st) {
          err = st.err;
          break;
        }
        await sleep(250);
      }
      const t = err ? await this.er.getTransaction(sig, { maxSupportedTransactionVersion: 0 }).catch(() => null) : null;
      const logs = t?.meta?.logMessages ?? [];
      const named = logs.map((l) => /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*)/.exec(l)).find(Boolean);
      const error = named ? `${named[2]} ${named[1]}: ${named[3]}` : err ? JSON.stringify(err) : "accepted?!";
      this.setAttempt(key, { label, rejected: !!err, error, sig, layer: "er" });
    } catch (e: any) {
      this.setAttempt(key, { label, rejected: true, error: errorMessage(String(e?.message ?? e)), layer: "er" });
    }
    // The run must not have changed: reload it from the ER to show that.
    await this.resyncQuiet();
  }

  private async resyncQuiet() {
    try {
      const info = await this.er.getAccountInfo(this.run!);
      if (info) {
        const acc = decodeAccount<RunAccount>("Run", info.data);
        this.st = fromChain(acc);
        this.chainCount = acc.moveCount;
        this.emit();
      }
    } catch {
      /* display only */
    }
  }

  get canBreak() {
    return this.stage === "ready" && this.pending === 0 && !!this.run && !!this.st;
  }

  /** One transaction of buys that together pass the 100-coin budget: the
   *  program refuses the buy that crosses it, and the whole transaction with it. */
  async breakBudget() {
    if (!this.canBreak) return;
    const st = this.st!;
    let left = G.BUDGET - st.stockCost;
    const basket = [...st.basket];
    const order = [0, 1, 2, 3, 4, 5].sort((a, b) => st.prices[b] - st.prices[a]);
    const buys: number[] = [];
    for (const i of order) {
      while (left >= 0 && basket[i] < G.MAX_UNITS && buys.length < 40) {
        buys.push(i);
        basket[i]++;
        left -= st.prices[i];
      }
      if (left < 0) break;
    }
    const ixs = buys.map((ing, k) =>
      buildIx("buy_stock", { signer: this.session.key.publicKey, run: this.run, log: this.log, sessionToken: this.token }, { seq: this.chainCount + k, ingredient: ing, up: true }),
    );
    const cost = buys.reduce((s, i) => s + st.prices[i], 0);
    await this.sendRejected("budget", `Buy ${buys.length} crates at once: ${cost}c on a ${G.BUDGET - st.stockCost}c budget`, [ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs], this.session.key);
  }

  /** SERVE while the stall is still closed (buying phase). */
  async breakEarlyServe() {
    if (!this.canBreak) return;
    const ix = buildIx("serve", { signer: this.session.key.publicKey, run: this.run, log: this.log, sessionToken: this.token }, { seq: this.chainCount, slot: 0 });
    await this.sendRejected("serve", "Serve a customer before the stall opens", [ix], this.session.key);
  }

  /** A move on your run signed by a key that is neither your burner nor your session key. */
  async breakStranger() {
    if (!this.canBreak) return;
    const stranger = Keypair.generate();
    const ix = buildIx("buy_stock", { signer: stranger.publicKey, run: this.run, log: this.log, sessionToken: null }, { seq: this.chainCount, ingredient: 0, up: true });
    await this.sendRejected("stranger", "Buy on your stall with a stranger's key", [ix], stranger);
  }

  /** Forged score: an account owned by Stall Dash whose bytes we write ourselves
   *  can't exist (only the program writes its accounts). Try it in a free
   *  simulation: create one, then ask verify_run to put it on the board. */
  async breakForge() {
    const key = "forge";
    const label = "Hand the board a run account the program never wrote";
    this.setAttempt(key, { label, busy: true, layer: "base" });
    try {
      const config = (await this.fetchBase<ConfigAccount>("Config", configPda()))!;
      const fake = Keypair.generate();
      const space = 8 + 196; // a Run account's size
      const mint = mintPda();
      const player = this.burner.publicKey;
      const tx = new Transaction().add(
        SystemProgram.createAccount({
          fromPubkey: config.sponsor, newAccountPubkey: fake.publicKey, space,
          lamports: await this.base.getMinimumBalanceForRentExemption(space), programId: PROGRAM_ID,
        }),
        buildIx("verify_run", {
          payer: config.sponsor, run: fake.publicKey, log: logPda(fake.publicKey), day: dayPda(this.dayId), config: configPda(),
          stall: stallPda(player), board: boardPda(this.dayId), mint, player, playerShares: ataFor(player, mint),
        }),
      );
      tx.feePayer = config.sponsor; // simulation only: no signatures checked, nothing lands
      tx.recentBlockhash = (await this.base.getLatestBlockhash()).blockhash;
      const sim = await this.base.simulateTransaction(tx);
      const logs = sim.value.logs ?? [];
      const named = logs.map((l) => /Error Code: (\w+)\. Error Number: (\d+)\. Error Message: (.*)/.exec(l)).find(Boolean);
      const error = named ? `${named[2]} ${named[1]}: ${named[3]}` : JSON.stringify(sim.value.err);
      this.setAttempt(key, {
        label, rejected: !!sim.value.err, error, layer: "base",
        note: "Simulated on devnet (free, nothing sent). Anyone can create an account owned by Stall Dash, but only the program can write its bytes, so a made-up run with a made-up profit can never pass.",
      });
    } catch (e: any) {
      this.setAttempt(key, { label, rejected: true, error: String(e?.message ?? e), layer: "base" });
    }
  }

  /** At the bell, before settling: one more SERVE, which the ER clock must refuse. */
  private async lateServe() {
    if (!this.run || !this.st || this.st.phase !== "open") return;
    const label = "Serve after the 60-second bell";
    for (let i = 0; i < 3; i++) {
      const ix = buildIx("serve", { signer: this.session.key.publicKey, run: this.run, log: this.log, sessionToken: this.token }, { seq: this.chainCount, slot: 0 });
      await this.sendRejected("late", label, [ix], this.session.key);
      if (!/ShiftOver/.test(this.attempts.late?.error ?? "") && /WrongPlate|NoCustomer/.test(this.attempts.late?.error ?? "")) {
        await sleep(1000); // the ER clock had not passed 60 s yet: ask again
        continue;
      }
      break;
    }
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
    this.finish = undefined;
    this.finishError = undefined;
    this.attempts = {};
    this.recheck = undefined;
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
