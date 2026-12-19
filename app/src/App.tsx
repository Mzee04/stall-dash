import { useEffect, useState, useSyncExternalStore } from "react";
import * as G from "../../shared/game";
import { baseAddrUrl, baseTxUrl, dayPda, erTxUrl } from "../../shared/chain";
import { ER_RPC, Shift } from "./shift";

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

  const rush = ["open", "closing", "settling"].includes(shift.stage) && shift.st?.phase === "open";
  return (
    <div className="app">
      <Lanterns />
      <header className="top">
        <span className="brand">Stall Dash</span>
        <span className="chip" title="Profit you keep as an SPL token">Stall Shares: {shift.shares ?? 0}</span>
      </header>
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
            <div className="crate-count">{st ? st.basket[i] : 0}</div>
            <div className="crate-buttons">
              <button aria-label={`Return one ${name}`} disabled={!ready || !st?.basket[i]} onClick={() => shift.tap(G.Op.BuyDown, i)}>−</button>
              <span className="crate-price">{st ? `${st.prices[i]}c` : "…"}</span>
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
  if (dish === undefined || dish === G.EMPTY_SLOT) {
    return <div className="ticket empty">{live ? "No one waiting" : "…"}</div>;
  }
  const need = G.recipeIngredients(dish);
  const match = live && st?.plate === G.RECIPES[dish];
  return (
    <div className={`ticket ${match ? "match" : ""}`}>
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

function Budget() {
  const cost = shift.st?.stockCost ?? 0;
  return (
    <section className="budget">
      <div className="budget-line">
        <span>Budget <b>{G.BUDGET}</b></span>
        <span>Stock cost <b>{cost}</b></span>
        <span>Left <b>{G.BUDGET - cost}</b></span>
      </div>
      <div className="bar"><div style={{ width: `${cost}%` }} /></div>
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
      {closing && <p className="status"><span className="spinner" /> {shift.status}</p>}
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
        Served {r.served} · waved on {r.skipped} · binned {r.binned} · {r.moves} moves on-chain
        {p50 !== undefined && ` · median confirmation ${p50} ms`}
      </p>
      <p className="bell-note">Stall Shares minting and today's ranking are the next build; this shift's profit is recorded on Solana.</p>
      <ul className="links">
        {r.settleSig && <li><a href={erTxUrl(r.settleSig, ER_RPC)} target="_blank" rel="noreferrer">Settle on the Ephemeral Rollup ↗</a></li>}
        {r.commitSig && <li><a href={baseTxUrl(r.commitSig)} target="_blank" rel="noreferrer">Run committed back to Solana ↗</a></li>}
        {shift.run && <li><a href={baseAddrUrl(shift.run)} target="_blank" rel="noreferrer">Your run account ↗</a></li>}
      </ul>
      <button className="open-btn" onClick={() => void shift.again()}>Next shift</button>
    </main>
  );
}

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
