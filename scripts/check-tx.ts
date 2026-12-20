// Read-only: for each Solana devnet signature, its status, fee payer, STALL
// balances before and after, and the program's instruction logs; for each
// --player, its Stall (nickname, shifts, cosmetics, feedback) and balances.
// Usage: npx ts-node -T scripts/check-tx.ts <sig>... [--player <pubkey>]...
import { PublicKey } from "@solana/web3.js";
import { connections } from "./lib/env";
import { ataFor, mintPda, nicknameText, stallPda } from "../shared/chain";
import { StallAccount, decodeAccount } from "../shared/codec";

(async () => {
  const { base } = connections();
  const args = process.argv.slice(2);
  const players = args.flatMap((a, i) => (args[i - 1] === "--player" ? [new PublicKey(a)] : []));
  const sigs = args.filter((a, i) => a !== "--player" && args[i - 1] !== "--player");
  const mint = mintPda();
  console.log(`Checked ${new Date().toISOString()} on devnet (read-only)`);
  for (const sig of sigs) {
    // Raw RPC: the ER's commit on Solana is a version 1 transaction, which web3.js 1.x will not request.
    const res: any = await (base as any)._rpcRequest("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 1, commitment: "confirmed" }]);
    if (res.error) throw new Error(`${sig}: ${res.error.message}`);
    const tx = res.result;
    if (!tx) { console.log(`\n${sig}: not found`); continue; }
    const bal = (arr: any[] | null | undefined) =>
      (arr ?? []).filter((b) => b.mint === mint.toBase58()).map((b) => `${b.owner.slice(0, 8)}… ${b.uiTokenAmount.uiAmountString}`).join(", ") || "-";
    console.log(`\n${sig}`);
    console.log(`  ${tx.meta?.err ? `FAILED ${JSON.stringify(tx.meta.err)}` : "ok"} · fee payer ${tx.transaction.message.accountKeys[0]} · ${new Date((tx.blockTime ?? 0) * 1000).toISOString()}`);
    console.log(`  STALL before: ${bal(tx.meta?.preTokenBalances)} | after: ${bal(tx.meta?.postTokenBalances)}`);
    for (const l of tx.meta?.logMessages ?? []) if (/Instruction: |Program log: [A-Z]/.test(l) && !/ComputeBudget/.test(l)) console.log(`  ${l.trim()}`);
  }
  for (const p of players) {
    const info = await base.getAccountInfo(stallPda(p));
    const ata = await base.getTokenAccountBalance(ataFor(p, mint)).catch(() => null);
    console.log(`\nplayer ${p.toBase58()}: STALL ${ata?.value.uiAmountString ?? 0}, SOL ${(await base.getBalance(p)) / 1e9}`);
    if (info) {
      const s = decodeAccount<StallAccount>("Stall", info.data);
      console.log(`  Stall: nickname "${nicknameText(s.nickname)}", shifts ${s.shifts}, best ${s.bestProfit}, lifetime ${s.lifetimeProfit}, cosmetics bits ${s.cosmetics}, ` +
        `feedback fun ${s.feedbackFun} clear ${s.feedbackClear} again ${s.feedbackAgain} (1 yes, 2 no)`);
    }
  }
  console.log(`\nSTALL supply ${(await base.getTokenSupply(mint)).value.uiAmountString}`);
})();
