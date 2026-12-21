// Subtle Web Audio API chimes with localStorage mute toggle.
// Zero external audio assets; silently no-ops if audio is muted or unavailable.

const KEY = "stall-dash-muted";
let ctx: AudioContext | null = null;

export function isMuted(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setMuted(muted: boolean): void {
  try {
    localStorage.setItem(KEY, muted ? "1" : "0");
  } catch {
    /* ignore storage errors */
  }
}

function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!ctx) ctx = new Ctor();
  if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
  return ctx;
}

function tone(c: AudioContext, freq: number, start: number, dur: number, gainPeak: number, type: OscillatorType = "triangle") {
  const osc = c.createOscillator();
  const gain = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  osc.connect(gain);
  gain.connect(c.destination);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}

/** Short warm two-note chime when a customer is served. */
export function playServeSound(price = 12): void {
  if (isMuted()) return;
  try {
    const c = audioContext();
    if (!c) return;
    const t = c.currentTime;
    const base = price >= 20 ? 587.33 : 523.25; // D5 for big dishes, C5 otherwise
    tone(c, base, t, 0.11, 0.11, "triangle");
    tone(c, base * 1.25, t + 0.055, 0.16, 0.1, "triangle");
  } catch {
    /* audio blocked or unsupported */
  }
}

/** Gentle bell chime when the 60-second shift closes. */
export function playBellSound(): void {
  if (isMuted()) return;
  try {
    const c = audioContext();
    if (!c) return;
    const t = c.currentTime;
    tone(c, 783.99, t, 0.35, 0.12, "sine");
    tone(c, 1046.5, t + 0.09, 0.45, 0.08, "sine");
  } catch {
    /* audio blocked or unsupported */
  }
}
