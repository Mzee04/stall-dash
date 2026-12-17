// Dev-only helpers for measuring the move pipeline from the browser console.
// Not included in production builds (imported behind import.meta.env.DEV).
import bs58 from "bs58";
import { Transaction } from "@solana/web3.js";
import { buildIx, decodeAccount } from "../../shared/codec";
import { errorName } from "../../shared/chain";
import * as G from "../../shared/game";

(window as any).__dev = { bs58, Transaction, buildIx, decodeAccount, errorName, G };
