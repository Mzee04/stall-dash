import { useEffect, useState, useSyncExternalStore } from "react";
import * as G from "../../shared/game";
import {
  COSMETICS, NICKNAME_RE, PROGRAM_ID, ataFor, baseAddrUrl, baseTxUrl, boardPda, dayPda, erTxUrl, mintPda,
} from "../../shared/chain";
import { ER_RPC, Shift, type Attempt } from "./shift";
import { isMuted, setMuted } from "./sound";

const ICON = ["🍜", "🌶️", "🍢", "🍵", "🍚", "🥬"];
const DISH_ICON = ["🍵", "🍚", "🍜", "🍢", "🌶️", "🏮"];

const shift = new Shift();
let started = false;
// One Shift per page: a code change in dev reloads the page (which resumes
// the saved shift) instead of hot-swapping in a second copy.
if (import.meta.hot) import.meta.hot.accept(() => location.reload());
if (import.meta.env.DEV) {
  (window as any).__shift = shift; // dev-only debugging handles
  void import("./dev");
}

export function App() {
  useSyncExternalStore(shift.subscribe, shift.getVersion);
  const [, setNow] = useState(0);
  useEffect(() => {
    if (!started) {
      started = true;
      void shift.start();
    }
    const id = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(id);
  }, []);

  const [stallOpen, setStallOpen] = useState(false);
  const [muted, setMutedState] = useState(() => isMuted());
  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setMutedState(next);
  };
  const rush = ["open", "closing", "settling"].includes(shift.stage) && shift.st?.phase === "open";
  const cos = shift.stall?.cosmetics ?? 0;
  return (
    <div className={`app ${cos & 1 ? "cos-lanterns" : ""} ${cos & 2 ? "cos-sign" : ""} ${cos & 4 ? "cos-awning" : ""}`}>
      <Lanterns />
      <header className="top">
        <span className="brand">Stall Dash</span>
        <div className="top-right">
          <button
            type="button"
            className="mute-btn"
            aria-label={muted ? "Unmute sound effects" : "Mute sound effects"}
            aria-pressed={muted}
            title={muted ? "Sound muted — tap to unmute" : "Sound on — tap to mute"}
            onClick={toggleMute}
          >
            {muted ? "🔇" : "🔊"}
          </button>
          <button className="chip" title="Your stall: profit you keep as an SPL token" aria-expanded={stallOpen} disabled={rush} onClick={() => setStallOpen(!stallOpen)}>
            Stall Shares: {shift.shares ?? 0} {stallOpen ? "▴" : "▾"}
          </button>
        </div>
      </header>
      {stallOpen && !rush && <YourStall onClose={() => setStallOpen(false)} />}
      {shift.stage === "error" ? <ErrorCard /> : shift.stage === "done" ? <Bell /> : rush ? <Rush /> : <Buying />}
      <Toast />
      <footer className="foot">
        Devnet game · every tap is a free MagicBlock Ephemeral Rollup transaction · no wallet, no real money
      </footer>
    </div>
  );
}

function Lanterns() {
  return (
    <div className="lanterns" aria-hidden>
      {Array.from({ length: 7 }, (_, i) => (
        <span key={i} className={`lantern l${i % 3}`} style={{ animationDelay: `${i * 0.4}s` }} />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ screen 1

function Buying() {
  const st = shift.st;
  const ready = shift.stage === "ready";
  return (
    <main className="screen">
      <Chalkboard />
      <DemandBoard />
      <section className="rail" aria-label="First customers">
        {[0, 1, 2].map((i) => (
          <Ticket key={i} dish={st ? G.customerDish(st.seed, st.demand, i) : undefined} />
        ))}
      </section>
      <section className="crates" aria-label="Stock crates">
        {G.INGREDIENTS.map((name, i) => (
          <div key={name} className="crate">
            <div className="crate-top">
              <span className="crate-icon">{ICON[i]}</span>
              <span className="crate-name">{name}</span>
            </div>
            <div className="crate-mid">
              <span className="crate-count">{st ? st.basket[i] : 0}</span>
              <span className="crate-price">{st ? `${st.prices[i]}c` : "…"}</span>
            </div>
            <div className="crate-buttons">
              <button aria-label={`Return one ${name}`} disabled={!ready || !st?.basket[i]} onClick={() => shift.tap(G.Op.BuyDown, i)}>−</button>
              <button aria-label={`Buy one ${name}`} disabled={!ready || !st || st.stockCost + st.prices[i] > G.BUDGET || st.basket[i] >= G.MAX_UNITS} onClick={() => shift.tap(G.Op.BuyUp, i)}>+</button>
            </div>
          </div>
        ))}
      </section>
      <Budget />
      <div className="actions">
        <button className="ghost-btn" disabled={!ready} onClick={() => shift.suggest()}>Suggested basket</button>
        <button className="open-btn" disabled={!ready || !st || st.stockCost === 0} onClick={() => shift.tap(G.Op.Open)}>
          OPEN STALL
        </button>
      </div>
      <Status />
      {ready && shift.okCount > 0 && <MoveMeta />}
      <TryToBreakIt />
      <details className="fold">
        <summary>Today's board</summary>
        <Board />
      </details>
    </main>
  );
}

function Chalkboard() {
  const d = shift.day;
  const y = shift.yesterday;
  const link = shift.seedSig ? baseTxUrl(shift.seedSig) : baseAddrUrl(dayPda(shift.dayId));
  return (
    <section className="chalkboard" aria-label="Today's market">
      <h2>
        {d ? (
          <>
            Today's market:{" "}
            <a href={link} target="_blank" rel="noreferrer">
              {d.seedSource === 1 ? "VRF" : "fallback"} draw #{d.day}
            </a>
          </>
        ) : (
          shift.stage === "seeding" ? "Today's market: drawing…" : "Today's market: loading…"
        )}
      </h2>
      {d?.seedSource === 2 && (
        <p className="banner">
          MagicBlock VRF didn't answer in time, so today uses{" "}
          {d.fallbackFrom ? `the VRF seed from ${fmtDay(d.fallbackFrom)}` : "the fixed fallback seed published in the repo"}.
          Fallback days get their own board.
        </p>
      )}
      <ul>
        {G.INGREDIENTS.map((name, i) => {
          const p = d?.prices[i];
          const was = y?.prices[i];
          const arrow = p === undefined || was === undefined ? "" : p > was ? "▲" : p < was ? "▼" : "=";
          const cls = arrow === "▲" ? "up" : arrow === "▼" ? "down" : "flat";
          return (
            <li key={name}>
              <span>{ICON[i]} {name}</span>
              <span className="dots" />
              <span className="price">{p ?? "?"}c</span>
              <span className={`arrow ${cls}`} title={was !== undefined ? `yesterday ${was}c` : "no board yesterday"}>
                {arrow || "·"}
              </span>
            </li>
          );
        })}
      </ul>
      {d && !y && <p className="chalk-note">▲▼ arrows compare with yesterday's board; there was none yesterday.</p>}
      {!d && <p className="chalk-note">{shift.status}</p>}
    </section>
  );
}

function DemandBoard() {
  const d = shift.day;
  if (!d) return <section className="demand">Today's crowd wants: …</section>;
  return (
    <section className="demand">
      <b>Today's crowd wants:</b> {G.topDishes(d.demand).map((x) => G.DISHES[x]).join(", ")}
      <span className="crowd"> · {d.crowdSize} customers tonight</span>
    </section>
  );
}

function Ticket({ dish, slot }: { dish?: number; slot?: number }) {
  const st = shift.st;
  const live = slot !== undefined;
  const fx = live && shift.serveFx && shift.serveFx.slot === slot && Date.now() - shift.serveFx.id < 850 ? shift.serveFx : undefined;
  if (dish === undefined || dish === G.EMPTY_SLOT) {
    return (
      <div className="ticket empty">
        {fx && <span key={fx.id} className="serve-pop">+{fx.amount}c</span>}
        {live ? "No one waiting" : "…"}
      </div>
    );
  }
  const need = G.recipeIngredients(dish);
  const match = live && st?.plate === G.RECIPES[dish];
  return (
    <div className={`ticket ${match ? "match" : ""} ${fx ? "served-flash" : ""}`}>
      {fx && <span key={fx.id} className="serve-pop">+{fx.amount}c</span>}
      <div className="ticket-head">
        <span>{DISH_ICON[dish]} {G.DISHES[dish]}</span>
        <span className="ticket-price">{G.MENU_PRICES[dish]}c</span>
      </div>
      <div className="ticket-needs">
        {need.map((i) => (
          <span key={i} className={live && st && st.plate & (1 << i) ? "have" : ""} title={G.INGREDIENTS[i]}>
            {ICON[i]}
          </span>
        ))}
      </div>
      {live && (
        <div className="ticket-buttons">
          <button className="serve-btn" onClick={() => shift.tap(G.Op.Serve, slot)}>SERVE</button>
          <button className="skip-btn" aria-label="Wave this customer on" title="Wave on (free)" onClick={() => shift.tap(G.Op.Skip, slot)}>✕</button>
        </div>
      )}
    </div>
  );
}

/** Pure client-side estimate of how many dishes and net margin the current
 *  basket can produce against today's loaded ingredient prices and demand. */
function estimateBasket(basket: number[], prices: number[], demand: number[]) {
  const stock = [...basket];
  const cost = basket.reduce((s, u, i) => s + u * prices[i], 0);
  // Rank dishes by demand-weighted profit so the preview reflects today's crowd.
  const order = [0, 1, 2, 3, 4, 5].sort((a, b) => {
    const costA = G.recipeIngredients(a).reduce((s, i) => s + prices[i], 0);
    const costB = G.recipeIngredients(b).reduce((s, i) => s + prices[i], 0);
    const scoreA = (G.MENU_PRICES[a] - costA) * demand[a];
    const scoreB = (G.MENU_PRICES[b] - costB) * demand[b];
    return scoreB - scoreA || (G.MENU_PRICES[b] - costB) - (G.MENU_PRICES[a] - costA);
  });
  let dishes = 0;
  let revenue = 0;
  for (let guard = 0; guard < 120; guard++) {
    let made = false;
    for (const d of order) {
      const req = G.recipeIngredients(d);
      if (req.every((i) => stock[i] > 0)) {
        for (const i of req) stock[i]--;
        dishes++;
        revenue += G.MENU_PRICES[d];
        made = true;
      }
    }
    if (!made) break;
  }
  return { dishes, revenue, profit: revenue - cost };
}

function Budget() {
  const st = shift.st;
  const cost = st?.stockCost ?? 0;
  const est = st && cost > 0 ? estimateBasket(st.basket, st.prices, st.demand) : undefined;
  return (
    <section className="budget">
      <div className="budget-line">
        <span>Budget <b>{G.BUDGET}</b></span>
        <span>Stock cost <b>{cost}</b></span>
        <span>Left <b>{G.BUDGET - cost}</b></span>
      </div>
      <div className="bar"><div style={{ width: `${cost}%` }} /></div>
      <div className="basket-preview">
        {est ? (
          est.dishes > 0 ? (
            <>
              Est. basket potential: <b>~{est.dishes} {est.dishes === 1 ? "dish" : "dishes"}</b> · {est.revenue}c rev ·{" "}
              <b className={est.profit >= 0 ? "pos" : "neg"}>
                {est.profit >= 0 ? "+" : "−"}{Math.abs(est.profit)}c net
              </b>
            </>
          ) : (
            <span className="muted">Est. basket potential: 0 complete dishes yet (pair ingredients to match a ticket)</span>
          )
        ) : (
          <span className="muted">Buy ingredients or tap Suggested basket to preview estimated margin</span>
        )}
      </div>
    </section>
  );
}

function Status() {
  const s = shift.stage;
  if (s === "ready") return <p className="status ok">Stall ready on the Ephemeral Rollup. Buy stock, then open.</p>;
  if (s === "seeding") {
    return (
      <p className="status">
        <span className="spinner" /> {shift.status}
        {shift.fallbackInS !== undefined && shift.fallbackInS > 0 && ` Fallback in ${shift.fallbackInS}s if it doesn't answer.`}
      </p>
    );
  }
  return <p className="status"><span className="spinner" /> {shift.status || "Setting up your stall…"}</p>;
}

// ------------------------------------------------------------------ rush

function Rush() {
  const st = shift.st!;
  const profit = st.revenue - st.stockCost;
  const left = shift.deadline ? Math.max(0, Math.ceil((shift.deadline - Date.now()) / 1000)) : G.SHIFT_SECONDS;
  const stockLeft = st.stock.reduce((a, b) => a + b, 0);
  const closing = shift.stage !== "open";
  return (
    <main className="screen rush">
      <section className="hud">
        <div className="hud-main">
          <div className={`profit ${profit >= 0 ? "pos" : "neg"}`}>
            <small>Profit</small>
            {profit >= 0 ? "+" : "−"}{Math.abs(profit)}c
          </div>
          <div className={`timer ${left <= 10 ? "late" : ""}`}>{closing ? "🔔" : `0:${String(left).padStart(2, "0")}`}</div>
          <div className="stock-left"><small>Stock left</small>{stockLeft}</div>
        </div>
        <MoveMeta />
        <Ticker />
      </section>
      <section className="rail live" aria-label="Customers">
        {[0, 1, 2].map((i) => <Ticket key={i} slot={i} dish={st.slots[i]} />)}
      </section>
      <section className="plate-row">
        <div className="plate" aria-label="Plate">
          {st.plate === 0 ? <span className="plate-empty">empty plate</span> : G.INGREDIENTS.map((n, i) => (st.plate & (1 << i) ? <span key={n}>{ICON[i]}</span> : null))}
        </div>
        <button className="bin-btn" disabled={st.plate === 0 || closing} onClick={() => shift.tap(G.Op.Bin)}>BIN</button>
      </section>
      <section className="pantry" aria-label="Ingredients">
        {G.INGREDIENTS.map((name, i) => (
          <button
            key={name}
            className={`ingredient ${st.stock[i] === 0 ? "out" : ""}`}
            disabled={closing || st.stock[i] === 0 || (st.plate & (1 << i)) !== 0}
            onClick={() => shift.tap(G.Op.Add, i)}
          >
            <span className="ing-icon">{ICON[i]}</span>
            <span className="ing-name">{name}</span>
            <span className="ing-count">{st.stock[i]}</span>
          </button>
        ))}
      </section>
      {closing && (
        <section className="settle-progress" aria-live="polite">
          <div className="provisional">
            Provisional profit:{" "}
            <b className={profit >= 0 ? "pos" : "neg"}>
              {profit >= 0 ? "+" : "−"}{Math.abs(profit)}c
            </b>{" "}
            <span className="provisional-tag">
              ({profit > 0 ? `est. +${profit} STALL · awaiting Solana verify` : "no STALL on a loss · awaiting verify"})
            </span>
          </div>
          <ol className="settle-steps">
            <li className="done">✓ Shift completed</li>
            <li className={shift.stage === "settling" ? "active" : "pending"}>
              {shift.stage === "settling" ? <span className="spinner" /> : "○"} Committing move log to Solana…
            </li>
            <li className="pending">○ Verifying profit &amp; minting STALL</li>
          </ol>
        </section>
      )}
    </main>
  );
}

function MoveMeta() {
  return (
    <p className="meta">
      On-chain moves: <b>{shift.okCount}</b> | last confirmation <b>{shift.lastMs ?? "–"}</b> ms | fees <b>0</b>
      {shift.pending > 0 && <span className="pending"> · {shift.pending} in flight</span>}
    </p>
  );
}

function Ticker() {
  return (
    <ul className="ticker" aria-label="Latest Ephemeral Rollup transactions">
      {shift.ticker.slice(0, 4).map((t) => (
        <li key={t.sig} className={t.ok ? "" : "bad"}>
          <a href={erTxUrl(t.sig, ER_RPC)} target="_blank" rel="noreferrer">{t.sig.slice(0, 10)}…</a>
          <span>{t.label}</span>
          <span>{t.ms} ms</span>
        </li>
      ))}
      {shift.ticker.length === 0 && <li className="muted">ER signatures appear here as you play</li>}
    </ul>
  );
}

// ------------------------------------------------------------------ bell

function Bell() {
  const r = shift.results!;
  const times = [...shift.times].sort((a, b) => a - b);
  const p50 = times.length ? times[Math.floor((times.length - 1) / 2)] : undefined;
  return (
    <main className="screen bell">
      <h2>🔔 Bell! Stall closed.</h2>
      <table className="breakdown">
        <tbody>
          <tr><td>Revenue</td><td>+{r.revenue}c</td></tr>
          <tr><td>Stock cost</td><td>−{r.stockCost}c</td></tr>
          <tr className="total"><td>Profit</td><td className={r.profit >= 0 ? "pos" : "neg"}>{r.profit >= 0 ? "+" : "−"}{Math.abs(r.profit)}c</td></tr>
        </tbody>
      </table>
      <p className="bell-stats">
        <span className="bell-stat">Served {r.served}</span>{" · "}
        <span className="bell-stat">waved on {r.skipped}</span>{" · "}
        <span className="bell-stat">binned {r.binned}</span>{" · "}
        <span className="bell-stat">{r.moves} moves on-chain</span>
        {p50 !== undefined && <>{" · "}<span className="bell-stat">median confirmation {p50} ms</span></>}
      </p>
      <Minted />
      <button className="open-btn" onClick={() => void shift.again()}>Next shift</button>
      {!shift.nickname && shift.finish && <NicknameForm />}
      {shift.finish && (shift.stall?.shifts ?? 0) > 0 && <Feedback />}
      <section className="panel">
        <h3>Today's board</h3>
        <Board highlight={shift.lastRun?.toBase58()} />
      </section>
      <details className="fold">
        <summary>Verify this run</summary>
        <VerifyPanel />
      </details>
      {shift.attempts.late && (
        <details className="fold" open>
          <summary>Try to break it</summary>
          <AttemptRow a={shift.attempts.late} />
        </details>
      )}
    </main>
  );
}

function Minted() {
  const f = shift.finish;
  if (shift.finishError) {
    return (
      <p className="bell-note">
        Not verified yet: {shift.finishError}{" "}
        <button className="link-btn" onClick={() => void shift.finishRun()}>Try again</button>
      </p>
    );
  }
  if (!f) {
    const prov = Math.max(shift.results?.profit ?? 0, 0);
    return (
      <section className="settle-progress" aria-live="polite">
        <div className="provisional">
          {prov > 0 ? (
            <>Provisional reward: <b className="pos">+{prov} STALL</b> <span className="provisional-tag">(unverified until Solana confirms)</span></>
          ) : (
            <>Provisional reward: <b>0 STALL</b> <span className="provisional-tag">(awaiting on-chain verification)</span></>
          )}
        </div>
        <ol className="settle-steps">
          <li className="done">✓ Move log committed to Solana</li>
          <li className="active"><span className="spinner" /> Verifying profit on-chain…</li>
          <li className="pending">○ Minting STALL shares</li>
        </ol>
      </section>
    );
  }
  const mint = mintPda();
  return (
    <section className="minted">
      <p className="minted-main">
        {f.shares > 0 ? <>+{f.shares} STALL minted to your stall</> : <>No shares this time: a losing shift mints nothing and takes nothing away.</>}
      </p>
      <p className="minted-sub">
        Replayed and verified on Solana
        {f.sig && <> · <a href={baseTxUrl(f.sig)} target="_blank" rel="noreferrer">verify_run ↗</a></>}
        {f.shares > 0 && <> · <a href={baseAddrUrl(ataFor(shift.burner.publicKey, mint))} target="_blank" rel="noreferrer">your token account ↗</a></>}
      </p>
      <p className="minted-rank">
        {f.rank ? <>Rank <b>#{f.rank}</b> of {f.verifiedRuns} verified shifts today</> : <>{f.verifiedRuns} verified shifts today; this one is outside the top 20</>}
        {f.paceFlagged && <span className="flag" title="Move gaps were near-constant or very fast. A heuristic, not proof of a bot: flagged runs rank below the rest."> · pace flagged</span>}
      </p>
    </section>
  );
}

function NicknameForm() {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const ok = NICKNAME_RE.test(name.trim());
  return (
    <form className="nick" onSubmit={async (e) => {
      e.preventDefault();
      if (!ok) return;
      setBusy(true);
      try {
        await shift.playerAction({ kind: "nickname", nickname: name.trim() });
        await shift.loadBoard();
        setMsg("");
      } catch (err: any) {
        setMsg(String(err?.message ?? err));
      }
      setBusy(false);
    }}>
      <label htmlFor="nick">Name on the board (optional)</label>
      <div className="row">
        <input id="nick" maxLength={16} value={name} placeholder="e.g. NightOwl" onChange={(e) => setName(e.target.value)} />
        <button className="ghost-btn" disabled={!ok || busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
      {msg && <p className="err">{msg}</p>}
    </form>
  );
}

/** Optional 3-question prompt (brief section 9), saved on the player's Stall
 *  by `leave_feedback`: fun 1-5, clear in 5 s and play again as 1 yes / 2 no. */
function Feedback() {
  const s = shift.stall;
  const answered = (s?.feedbackFun ?? 0) > 0;
  const [open, setOpen] = useState(!answered);
  const [fun, setFun] = useState(0);
  const [clear, setClear] = useState(0);
  const [again, setAgain] = useState(0);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string }>();
  if (!open) {
    return (
      <p className="small muted">
        {msg?.ok ? <>Thanks! Saved on Solana{msg.sig && <> · <a href={baseTxUrl(msg.sig)} target="_blank" rel="noreferrer">transaction ↗</a></>}. </> : "Feedback saved. "}
        <button className="link-btn" onClick={() => setOpen(true)}>Change it</button>
      </p>
    );
  }
  const yesNo = (v: number, set: (n: number) => void, label: string) => (
    <div className="choices" role="group" aria-label={label}>
      {[["Yes", 1], ["No", 2]].map(([t, n]) => (
        <button key={t} type="button" aria-pressed={v === n} className={v === n ? "on" : ""} onClick={() => set(n as number)}>{t}</button>
      ))}
    </div>
  );
  return (
    <form className="panel feedback" onSubmit={async (e) => {
      e.preventDefault();
      setBusy(true);
      try {
        const sig = await shift.playerAction({ kind: "feedback", fun, clear, again });
        setMsg({ ok: true, text: "", sig });
        setOpen(false);
      } catch (err: any) {
        setMsg({ ok: false, text: String(err?.message ?? err) });
      }
      setBusy(false);
    }}>
      <h3>Quick feedback <span className="small muted">(optional, 3 taps)</span></h3>
      <span>How fun was that?</span>
      <div className="choices" role="group" aria-label="How fun was that, 1 to 5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" aria-pressed={fun === n} className={fun === n ? "on" : ""} onClick={() => setFun(n)}>{n}</button>
        ))}
      </div>
      <span>Did it make sense within 5 seconds?</span>
      {yesNo(clear, setClear, "Did it make sense within 5 seconds")}
      <span>Would you play again?</span>
      {yesNo(again, setAgain, "Would you play again")}
      <div className="row">
        <button className="ghost-btn" disabled={busy || !fun || !clear || !again}>{busy ? "Saving…" : "Send feedback"}</button>
        {answered && <button type="button" className="link-btn" onClick={() => setOpen(false)}>Cancel</button>}
      </div>
      <p className="small muted">Saved to your stall on Solana devnet with your nickname, if you set one. Nothing else is collected.</p>
      {msg && !msg.ok && <p className="err small">{msg.text}</p>}
    </form>
  );
}

function Board({ highlight }: { highlight?: string }) {
  const b = shift.board;
  if (!b || b.entries.length === 0) return <p className="muted small">No verified shifts on today's board yet.</p>;
  return (
    <>
      {shift.boardFallbackDay && (
        <p className="board-note">
          No verified shifts on today's board yet — showing yesterday's board ({fmtDay(shift.boardFallbackDay)}).
        </p>
      )}
      {b.seedSource === 2 && <p className="banner">Fallback-seed day: this board is kept apart from VRF days.</p>}
      <ol className="board">
        {shift.boardRows.slice(0, 10).map((e, i) => (
          <li key={e.run.toBase58()} className={e.run.toBase58() === highlight ? "me" : e.player.equals(shift.burner.publicKey) ? "mine" : ""}>
            <span className="rank">{i + 1}</span>
            <span className="who">{e.name}{e.paceFlagged && <span className="flag" title="Unverified pace (heuristic)"> ⚑</span>}</span>
            <span className="served">{e.served} served</span>
            <a className={e.profit >= 0 ? "pos" : "neg"} href={baseAddrUrl(e.run)} target="_blank" rel="noreferrer">{e.profit >= 0 ? "+" : "−"}{Math.abs(e.profit)}</a>
          </li>
        ))}
      </ol>
      <p className="muted small">
        {b.verifiedRuns} verified shifts · only <code>verify_run</code> writes this board, after replaying each run's move log ·{" "}
        <a href={baseAddrUrl(boardPda(b.day))} target="_blank" rel="noreferrer">board account ↗</a> · ⚑ = pace flagged (a heuristic: near-constant or very fast taps), listed below the rest
      </p>
    </>
  );
}

function VerifyPanel() {
  const r = shift.results;
  const d = shift.day;
  const [local, setLocal] = useState<string>();
  return (
    <div className="verify">
      <dl>
        <dt>Program</dt><dd><a href={baseAddrUrl(PROGRAM_ID)} target="_blank" rel="noreferrer">{short(PROGRAM_ID.toBase58())} ↗</a></dd>
        <dt>Day</dt><dd><a href={baseAddrUrl(dayPda(shift.dayId))} target="_blank" rel="noreferrer">{shift.dayId} ↗</a> · seed from {d?.seedSource === 1 ? "MagicBlock VRF" : d?.seedSource === 2 ? "fallback (labelled)" : "…"}</dd>
        {d && d.seedSource !== 0 && <><dt>Prices</dt><dd>{G.PRICE_RULES[d.priceRule]?.label ?? `rule ${d.priceRule}`}, <code>{G.PRICE_RULES[d.priceRule]?.min} + seed byte mod {G.PRICE_RULES[d.priceRule]?.spread}</code></dd></>}
        {shift.vrfRequestSig && <><dt>VRF request</dt><dd><a href={baseTxUrl(shift.vrfRequestSig)} target="_blank" rel="noreferrer">{short(shift.vrfRequestSig)} ↗</a></dd></>}
        {shift.seedSig && <><dt>{d?.seedSource === 2 ? "Fallback seed" : "VRF callback"}</dt><dd><a href={baseTxUrl(shift.seedSig)} target="_blank" rel="noreferrer">{short(shift.seedSig)} ↗</a></dd></>}
        {shift.setupSig && <><dt>Delegation</dt><dd><a href={baseTxUrl(shift.setupSig)} target="_blank" rel="noreferrer">{short(shift.setupSig)} ↗</a> (setup: session key, run, delegate to the ER)</dd></>}
        {r?.settleSig && <><dt>Settle</dt><dd><a href={erTxUrl(r.settleSig, ER_RPC)} target="_blank" rel="noreferrer">{short(r.settleSig)} ↗</a> (on the Ephemeral Rollup)</dd></>}
        {r?.commitSig && <><dt>Commit</dt><dd><a href={baseTxUrl(r.commitSig)} target="_blank" rel="noreferrer">{short(r.commitSig)} ↗</a> (back on Solana)</dd></>}
        {shift.finish?.sig && <><dt>Verify + mint</dt><dd><a href={baseTxUrl(shift.finish.sig)} target="_blank" rel="noreferrer">{short(shift.finish.sig)} ↗</a></dd></>}
        {shift.lastRun && <><dt>Run</dt><dd><a href={baseAddrUrl(shift.lastRun)} target="_blank" rel="noreferrer">{short(shift.lastRun.toBase58())} ↗</a></dd></>}
      </dl>
      <div className="row">
        <button className="ghost-btn" disabled={shift.recheck?.busy} onClick={() => void shift.recheckRun()}>Re-check this run on-chain</button>
        <button className="ghost-btn" onClick={async () => {
          const x = await shift.replayHere();
          setLocal(!x ? "Run not found" : x.replay.ok && x.replay.profit === x.run.profit
            ? `Replayed ${x.run.moveCount} moves in this browser: profit ${x.replay.profit}, the same as on-chain.`
            : `Mismatch: ${x.replay.why ?? `profit ${x.replay.profit} vs ${x.run.profit}`}`);
        }}>Replay it here</button>
      </div>
      {shift.recheck?.busy && <p className="status"><span className="spinner" /> Asking the program to replay the log…</p>}
      {shift.recheck?.line && <p className={shift.recheck.ok ? "ok small" : "err small"}>Program says: {shift.recheck.line} (free simulation on devnet)</p>}
      {local && <p className="small">{local}</p>}
    </div>
  );
}

function TryToBreakIt() {
  const can = shift.canBreak;
  const a = shift.attempts;
  return (
    <details className="fold">
      <summary>Try to break it</summary>
      <p className="small muted">Each button sends a real cheat to the program. Your stall is not changed: watch the program refuse it.</p>
      <div className="break">
        <button disabled={!can} onClick={() => void shift.breakBudget()}>Buy over budget</button>
        <button disabled={!can} onClick={() => void shift.breakEarlyServe()}>Serve before opening</button>
        <button disabled={!can} onClick={() => void shift.breakStranger()}>Use a stranger's key</button>
        <button onClick={() => void shift.breakForge()}>Forge a board score</button>
      </div>
      {!can && <p className="small muted">The stall must be ready, with no moves in flight.</p>}
      {(["budget", "serve", "stranger", "forge"] as const).map((k) => a[k] && <AttemptRow key={k} a={a[k]} />)}
      <p className="small muted">A serve after the 60-second bell is tried at every bell and shown there.</p>
    </details>
  );
}

function AttemptRow({ a }: { a: Attempt }) {
  return (
    <div className={`attempt ${a.busy ? "" : a.rejected ? "refused" : "accepted"}`}>
      <b>{a.label}</b>
      {a.busy ? (
        <span className="status"><span className="spinner" /> sending…</span>
      ) : (
        <span>
          {a.rejected ? "✋ Refused by the program: " : "Not refused: "}
          <code>{a.error}</code>
          {a.sig && <> · <a href={a.layer === "er" ? erTxUrl(a.sig, ER_RPC) : baseTxUrl(a.sig)} target="_blank" rel="noreferrer">failed transaction ↗</a></>}
        </span>
      )}
      {a.note && <span className="small muted">{a.note}</span>}
    </div>
  );
}

function YourStall({ onClose }: { onClose: () => void }) {
  const s = shift.stall;
  const shares = shift.shares ?? 0;
  const mint = mintPda();
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string; sig?: string }>();
  const run = async (what: string, body: Record<string, unknown>, done: string) => {
    setBusy(what);
    setMsg(undefined);
    try {
      const sig = await shift.playerAction(body);
      setMsg({ ok: true, text: done, sig });
    } catch (e: any) {
      setMsg({ ok: false, text: String(e?.message ?? e) });
    }
    setBusy("");
  };
  const amt = Number(amount);
  return (
    <section className="panel your-stall" aria-label="Your stall">
      <div className="panel-head">
        <h3>Your stall{shift.nickname && `: ${shift.nickname}`}</h3>
        <button className="link-btn" onClick={onClose}>Close</button>
      </div>
      <div className="stats">
        <div><small>Stall Shares</small><b>{shares}</b></div>
        <div><small>Lifetime profit</small><b>{s?.lifetimeProfit ?? 0}</b></div>
        <div><small>Shifts</small><b>{s?.shifts ?? 0}</b></div>
        <div><small>Best</small><b>{s && s.shifts > 0 ? s.bestProfit : "–"}</b></div>
      </div>
      <p className="small">
        STALL is a real SPL token on Solana devnet, minted only by the program from verified profit.{" "}
        <a href={baseAddrUrl(ataFor(shift.burner.publicKey, mint))} target="_blank" rel="noreferrer">Your token account ↗</a> ·{" "}
        <a href={baseAddrUrl(mint)} target="_blank" rel="noreferrer">STALL mint ↗</a>
      </p>
      <h4>Send shares</h4>
      <form className="send" onSubmit={(e) => {
        e.preventDefault();
        void run("send", { kind: "send", to: to.trim(), amount: amt }, `Sent ${amt} STALL.`);
      }}>
        <input placeholder="Recipient Solana address" value={to} onChange={(e) => setTo(e.target.value)} />
        <div className="row">
          <input type="number" min={1} max={shares} placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          <button className="ghost-btn" disabled={!!busy || !to.trim() || !Number.isInteger(amt) || amt < 1 || amt > shares}>{busy === "send" ? "Sending…" : "Send"}</button>
        </div>
      </form>
      <h4>Upgrade stall</h4>
      <ul className="upgrades">
        {COSMETICS.map((c, i) => {
          const owned = ((s?.cosmetics ?? 0) & (1 << i)) !== 0;
          return (
            <li key={c.name}>
              <span>{c.name}</span>
              {owned ? <span className="ok small">owned</span> : (
                <button className="ghost-btn" disabled={!!busy || shares < c.price}
                  onClick={() => void run(`up${i}`, { kind: "upgrade", cosmetic: i }, `${c.name} bought: ${c.price} STALL burned.`)}>
                  {busy === `up${i}` ? "Buying…" : `Burn ${c.price}`}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {msg && <p className={msg.ok ? "ok small" : "err small"}>{msg.text}{msg.sig && <> <a href={baseTxUrl(msg.sig)} target="_blank" rel="noreferrer">transaction ↗</a></>}</p>}
      <p className="small muted">Your stall's key lives only in this browser. Clearing site data loses access to these shares.</p>
    </section>
  );
}

const short = (s: string) => `${s.slice(0, 6)}…${s.slice(-4)}`;

// ------------------------------------------------------------------ misc

function ErrorCard() {
  return (
    <main className="screen">
      <section className="error-card" role="alert">
        <h2>The stall can't open right now</h2>
        <p>{shift.error}</p>
        <button className="open-btn" onClick={() => location.reload()}>Try again</button>
      </section>
    </main>
  );
}

function Toast() {
  const t = shift.toast;
  if (!t || Date.now() - t.at > 2600) return null;
  return <div className="toast" role="status">{t.text}</div>;
}

const fmtDay = (d: number) => `${Math.floor(d / 10000)}-${String(Math.floor(d / 100) % 100).padStart(2, "0")}-${String(d % 100).padStart(2, "0")}`;
