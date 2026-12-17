// GET /api/day: make sure today's market has a seed (MagicBlock VRF, or the
// visible fallback once VRF has had 2 minutes). Vercel Cron calls it daily
// just after 00:00 UTC; /api/setup does the same check before each shift.
import type { IncomingMessage, ServerResponse } from "http";
import { HttpError, ensureDay, fail, send } from "../server/sponsor";

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const secret = process.env.CRON_SECRET;
    if (secret && req.headers.authorization !== `Bearer ${secret}`) throw new HttpError(401, "unauthorized", "Cron only.");
    const s = await ensureDay();
    send(res, 200, s.status === "ready"
      ? { status: "ready", day: s.day.day, seedSource: s.day.seedSource, fallbackFrom: s.day.fallbackFrom, action: s.action, sig: s.sig }
      : s);
  } catch (e) {
    fail(res, e);
  }
}
