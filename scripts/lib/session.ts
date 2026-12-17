// MagicBlock session-keys (gum) program: SessionTokenV2 helpers.
// Built by hand from the session-keys 3.1.1 crate source (create_session_v2 and
// CreateSessionTokenV2), so the browser does not need gum-sdk's older Anchor.
import { createHash } from "crypto";
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";

export const SESSION_PROGRAM_ID = new PublicKey("KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5");

export function sessionTokenPda(targetProgram: PublicKey, sessionSigner: PublicKey, authority: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("session_token_v2"), targetProgram.toBuffer(), sessionSigner.toBuffer(), authority.toBuffer()],
    SESSION_PROGRAM_ID,
  )[0];
}

function discriminator(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

/** create_session_v2(top_up: Option<bool>, valid_until: Option<i64>, lamports: Option<u64>) */
export function createSessionV2Ix(args: {
  targetProgram: PublicKey;
  sessionSigner: PublicKey;
  authority: PublicKey;
  feePayer: PublicKey;
  validUntil: number; // unix seconds, at most 7 days ahead
}): TransactionInstruction {
  const validUntil = Buffer.alloc(8);
  validUntil.writeBigInt64LE(BigInt(args.validUntil));
  const data = Buffer.concat([
    discriminator("create_session_v2"),
    Buffer.from([1, 0]), // Some(false): no top-up, ER moves are free
    Buffer.from([1]),
    validUntil, // Some(valid_until)
    Buffer.from([0]), // lamports: None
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
