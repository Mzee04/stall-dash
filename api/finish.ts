// POST /api/finish {run}: after a shift is settled and back on Solana, the
// sponsor sends `verify_run`: the program replays the move log on the day's
// market and, if it matches, mints the profit as STALL, adds the shift to the
// player's Stall and to the day's board. Anyone may ask for any run: the
// program decides; a run is verified once.
import type { IncomingMessage, ServerResponse } from "http";
import { PublicKey } from "@solana/web3.js";
import { HttpError, clientIp, fail, finishRun, rateLimit, readJson, send } from "../server/sponsor";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") throw new HttpError(405, "method", "Use POST.");
    const body = await readJson(req);
    let run: PublicKey;
    try {
      run = new PublicKey(String(body.run));
    } catch {
      throw new HttpError(400, "bad-key", "Bad run address.");
    }
    rateLimit(`finish:${clientIp(req)}`, 60, 10 * 60_000, "Too many requests from here. Wait a few minutes.");
    send(res, 200, await finishRun(run));
  } catch (e) {
    fail(res, e);
  }
}
