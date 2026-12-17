// MagicBlock session-keys (gum) program: SessionTokenV2 helpers.
// Built by hand from the session-keys 3.1.1 crate source (create_session_v2 and
// CreateSessionTokenV2), so neither the browser nor the API needs gum-sdk,
// which depends on the older @coral-xyz/anchor 0.30.
import { Buffer } from "buffer";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const SESSION_PROGRAM_ID = new PublicKey("KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5");
/** Longest session the program accepts (7 days). */
export const MAX_SESSION_SECONDS = 7 * 24 * 3600;

export function sessionTokenPda(targetProgram: PublicKey, sessionSigner: PublicKey, authority: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [new TextEncoder().encode("session_token_v2"), targetProgram.toBytes(), sessionSigner.toBytes(), authority.toBytes()],
    SESSION_PROGRAM_ID,
  )[0];
}

/** sha256("global:create_session_v2")[0..8] */
const CREATE_SESSION_V2 = [223, 233, 108, 7, 65, 194, 235, 38];

/** create_session_v2(top_up: Option<bool>, valid_until: Option<i64>, lamports: Option<u64>) */
export function createSessionV2Ix(args: {
  targetProgram: PublicKey;
  sessionSigner: PublicKey;
  authority: PublicKey;
  feePayer: PublicKey;
  validUntil: number; // unix seconds, at most 7 days ahead
}): TransactionInstruction {
  const validUntil = new Uint8Array(8);
  new DataView(validUntil.buffer).setBigInt64(0, BigInt(args.validUntil), true);
  const data = Buffer.from([
    ...CREATE_SESSION_V2,
    1, 0, // top_up: Some(false), ER moves are free
    1, ...validUntil, // valid_until: Some(..)
    0, // lamports: None
  ]);
  return new TransactionInstruction({
    programId: SESSION_PROGRAM_ID,
    keys: [
      { pubkey: sessionTokenPda(args.targetProgram, args.sessionSigner, args.authority), isSigner: false, isWritable: true },
      { pubkey: args.sessionSigner, isSigner: true, isWritable: true },
      { pubkey: args.feePayer, isSigner: true, isWritable: true },
      { pubkey: args.authority, isSigner: true, isWritable: false },
      { pubkey: args.targetProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

/** The message a player's burner key signs to ask the sponsor for a new shift. */
export const setupMessage = (player: string, session: string, ts: number) =>
  `Stall Dash setup\nplayer: ${player}\nsession: ${session}\nts: ${ts}`;
