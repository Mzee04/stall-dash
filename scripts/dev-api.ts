// Local stand-in for the Vercel functions in api/, for `npm run dev`.
// Loads the sponsor key from keys/sponsor.json into this process only (never
// printed), then serves the api/ functions on http://localhost:8787.
import fs from "fs";
import http from "http";
import path from "path";
import setup from "../api/setup";
import day from "../api/day";
import finish from "../api/finish";
import player from "../api/player";

const ROOT = path.resolve(__dirname, "..");
process.env.SPONSOR_SECRET_KEY ||= fs.readFileSync(path.join(ROOT, "keys", "sponsor.json"), "utf8");

const routes: Record<string, (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>> = {
  "/api/setup": setup,
  "/api/day": day,
  "/api/finish": finish,
  "/api/player": player,
};

http
  .createServer(async (req, res) => {
    const route = routes[(req.url ?? "").split("?")[0]];
    const t0 = Date.now();
    if (!route) {
      res.statusCode = 404;
      return res.end("not found");
    }
    await route(req, res);
    console.log(`${req.method} ${req.url} -> ${res.statusCode} in ${Date.now() - t0} ms`);
  })
  .listen(8787, () => console.log("dev API on http://localhost:8787 (sponsor key loaded from keys/, not printed)"));
