//! MagicBlock VRF for the daily market: the request from the base layer and
//! the callback that seeds the Day. API names checked in
//! ephemeral-vrf-sdk 0.20.1 (re-exported by ephemeral-rollups-sdk 0.20.1) and
//! in magicblock-engine-examples/roll-dice.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{vrf, vrf_callback};
use ephemeral_rollups_sdk::vrf::consts::{program_identity_pubkey, DEFAULT_QUEUE};

use crate::state::*;

/// This program's VRF identity PDA (["identity"], this program), derived at
/// compile time as the SDK asks.
pub const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&crate::ID);

/// A pending day may ask VRF again after this long without a callback.
pub const VRF_RETRY_SECONDS: i64 = 600;
/// One request plus up to 3 retries.
pub const MAX_VRF_REQUESTS: u8 = 4;
/// Anyone may switch a still-pending day to the fallback seed this long after
/// the last VRF request (or after the day was created, if none was made).
pub const FALLBACK_AFTER_SECONDS: i64 = 120;

#[vrf]
#[derive(Accounts)]
#[instruction(day_id: u32)]
pub struct RequestDaySeed<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [DAY_SEED, &day_id.to_le_bytes()], bump = day.bump)]
    pub day: Box<Account<'info, Day>>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// CHECK: the devnet VRF oracle queue, fixed by address.
    #[account(mut, address = DEFAULT_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
}

impl RequestDaySeed<'_> {
    pub(crate) fn send_request(&self, ix: &anchor_lang::solana_program::instruction::Instruction) -> Result<()> {
        self.invoke_signed_vrf(self.payer.as_ref(), ix)?;
        Ok(())
    }
}

/// Called by the VRF program. `#[vrf_callback]` adds `vrf_program_identity:
/// Signer` fixed to this program's scoped VRF identity, so nobody else can
/// call it. Account order matches `accounts_metas` in the request.
#[vrf_callback]
#[derive(Accounts)]
pub struct SeedDay<'info> {
    #[account(mut)]
    pub day: Box<Account<'info, Day>>,
    #[account(mut)]
    pub config: Box<Account<'info, Config>>,
}
