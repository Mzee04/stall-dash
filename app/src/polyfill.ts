// Some Solana packages expect Node's global Buffer; load this before them.
import { Buffer } from "buffer";
(globalThis as any).Buffer ??= Buffer;
