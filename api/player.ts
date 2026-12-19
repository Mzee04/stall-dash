// POST /api/player: base-layer actions the player's burner key signs, with the
// sponsor paying the fee (players hold no SOL):
//   {kind: "send", player, to, amount}       Send Stall Shares (SPL transfer)
//   {kind: "upgrade", player, cosmetic}      Burn STALL for a stall upgrade
//   {kind: "nickname", player, nickname}     Name on the board
//   {kind: "feedback", player, fun, clear, again}
// The sponsor builds the transaction and signs it as fee payer only; the
// browser adds the burner's signature and sends it. A request for someone
// else's key gets a transaction nobody else can sign.
import type { IncomingMessage, ServerResponse } from "http";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { NICKNAME_RE, ataFor, configPda, mintPda, stallPda } from "../shared/chain";
import { buildIx } from "../shared/codec";
import { createAtaIdempotentIx, tokenAmount, transferCheckedIx } from "../shared/token";
import { HttpError, clientIp, context, fail, rateLimit, readJson, send } from "../server/sponsor";

const key = (v: unknown, what: string) => {
  try {
    return new PublicKey(String(v));
  } catch {
    throw new HttpError(400, "bad-key", `Bad ${what} address.`);
  }
};

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== "POST") throw new HttpError(405, "method", "Use POST.");
    const body = await readJson(req);
    const player = key(body.player, "player");
    rateLimit(`player:${clientIp(req)}`, 30, 10 * 60_000, "Too many requests from here. Wait a few minutes.");
    const { sponsor, base } = context();
    const mint = mintPda();
    const shares = ataFor(player, mint);
    const ixs: TransactionInstruction[] = [];

    switch (body.kind) {
      case "send": {
        const to = key(body.to, "recipient");
        if (!PublicKey.isOnCurve(to.toBytes())) throw new HttpError(400, "bad-key", "Send to a wallet address, not a program address.");
        if (to.equals(player)) throw new HttpError(400, "self", "That is your own address.");
        const amount = Number(body.amount);
        if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) throw new HttpError(400, "bad-amount", "Amount must be a whole number of shares.");
        const info = await base.getAccountInfo(shares, "confirmed");
        const have = info ? tokenAmount(info.data) : 0;
        if (have < amount) throw new HttpError(400, "not-enough", `You have ${have} Stall Shares.`);
        rateLimit(`send:${player.toBase58()}`, 10, 60 * 60_000, "Ten sends an hour per stall. Try later.");
        const dest = ataFor(to, mint);
        ixs.push(createAtaIdempotentIx(sponsor.publicKey, dest, to, mint), transferCheckedIx(shares, mint, dest, player, amount, 0));
        break;
      }
      case "upgrade": {
        const cosmetic = Number(body.cosmetic);
        if (![0, 1, 2].includes(cosmetic)) throw new HttpError(400, "bad-cosmetic", "Unknown upgrade.");
        ixs.push(buildIx("upgrade_stall", { player, stall: stallPda(player), config: configPda(), mint, playerShares: shares }, { cosmetic }));
        break;
      }
      case "nickname": {
        const name = String(body.nickname ?? "").trim();
        if (!NICKNAME_RE.test(name)) throw new HttpError(400, "bad-nickname", "Nickname: up to 16 letters, digits, space, dot, dash or underscore.");
        const bytes = new Array(16).fill(0);
        for (let i = 0; i < name.length; i++) bytes[i] = name.charCodeAt(i);
        ixs.push(buildIx("set_nickname", { player, stall: stallPda(player) }, { nickname: bytes }));
        break;
      }
      case "feedback": {
        const fun = Number(body.fun), clear = Number(body.clear), again = Number(body.again);
        if (![1, 2, 3, 4, 5].includes(fun) || ![1, 2].includes(clear) || ![1, 2].includes(again)) {
          throw new HttpError(400, "bad-feedback", "Answer all three questions.");
        }
        ixs.push(buildIx("leave_feedback", { player, stall: stallPda(player) }, { fun, clear, again }));
        break;
      }
      default:
        throw new HttpError(400, "bad-kind", "Unknown action.");
    }

    const tx = new Transaction().add(...ixs);
    tx.feePayer = sponsor.publicKey;
    const { blockhash, lastValidBlockHeight } = await base.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.partialSign(sponsor);
    send(res, 200, { tx: tx.serialize({ requireAllSignatures: false }).toString("base64"), lastValidBlockHeight });
  } catch (e) {
    fail(res, e);
  }
}
