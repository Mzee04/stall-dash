//! Stall Dash program.
//!
//! M0 contents: a session-key spike only. It checks, on devnet, the two ways the
//! brief allows a session key to sign Ephemeral Rollup (ER) moves:
//!   A. the `session-keys` crate with `SessionTokenV2` (the official example);
//!   B. a session pubkey and expiry stored on a base-layer profile PDA that ER
//!      instructions read as a non-delegated account.
//! The real game instructions replace this in M1.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use session_keys::{session_auth_or, Session, SessionError, SessionTokenV2};

declare_id!("8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG");

pub const SPIKE_PROFILE_SEED: &[u8] = b"sprofile";
pub const SPIKE_RUN_SEED: &[u8] = b"srun";

#[ephemeral]
#[program]
pub mod stall_dash {
    use super::*;

    /// Base layer. The sponsor pays; the burner signs to prove it owns the profile.
    /// Stores the option-B session key and expiry on the profile.
    pub fn spike_setup(ctx: Context<SpikeSetup>, session: Pubkey, expiry: i64) -> Result<()> {
        let profile = &mut ctx.accounts.profile;
        profile.player = ctx.accounts.player.key();
        profile.session = session;
        profile.session_expiry = expiry;
        let run = &mut ctx.accounts.run;
        run.player = ctx.accounts.player.key();
        run.taps_a = 0;
        run.taps_b = 0;
        Ok(())
    }

    /// Base layer. Delegates the run to the ER validator passed as the first
    /// remaining account.
    pub fn spike_delegate(ctx: Context<SpikeDelegate>, player: Pubkey) -> Result<()> {
        ctx.accounts.delegate_run(
            &ctx.accounts.payer,
            &[SPIKE_RUN_SEED, player.as_ref()],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// ER. Option A: signed by a session key holding a SessionTokenV2, or by the burner.
    #[session_auth_or(
        ctx.accounts.run.player == ctx.accounts.signer.key(),
        SessionError::InvalidToken
    )]
    pub fn spike_tap_a(ctx: Context<SpikeTapA>) -> Result<()> {
        ctx.accounts.run.taps_a += 1;
        Ok(())
    }

    /// ER. Option B: signed by the session key stored on the base-layer profile
    /// (read on the ER as a non-delegated account), or by the burner.
    pub fn spike_tap_b(ctx: Context<SpikeTapB>) -> Result<()> {
        let signer = ctx.accounts.signer.key();
        let profile = &ctx.accounts.profile;
        let now = Clock::get()?.unix_timestamp;
        require!(
            signer == profile.player || (signer == profile.session && now < profile.session_expiry),
            SpikeError::BadSession
        );
        ctx.accounts.run.taps_b += 1;
        Ok(())
    }

    /// ER. Anyone can settle: commit the run back to Solana and undelegate it.
    pub fn spike_settle(ctx: Context<SpikeSettle>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.run.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct SpikeSetup<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    pub player: Signer<'info>,
    #[account(init, payer = sponsor, space = 8 + SpikeProfile::INIT_SPACE,
        seeds = [SPIKE_PROFILE_SEED, player.key().as_ref()], bump)]
    pub profile: Account<'info, SpikeProfile>,
    #[account(init, payer = sponsor, space = 8 + SpikeRun::INIT_SPACE,
        seeds = [SPIKE_RUN_SEED, player.key().as_ref()], bump)]
    pub run: Account<'info, SpikeRun>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(player: Pubkey)]
pub struct SpikeDelegate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the run PDA; seeds checked here and in the delegate CPI.
    #[account(mut, del, seeds = [SPIKE_RUN_SEED, player.as_ref()], bump)]
    pub run: UncheckedAccount<'info>,
}

#[derive(Accounts, Session)]
pub struct SpikeTapA<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,
    #[account(mut, seeds = [SPIKE_RUN_SEED, run.player.as_ref()], bump)]
    pub run: Account<'info, SpikeRun>,
    #[session(signer = signer, authority = run.player.key())]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

#[derive(Accounts)]
pub struct SpikeTapB<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [SPIKE_RUN_SEED, run.player.as_ref()], bump)]
    pub run: Account<'info, SpikeRun>,
    #[account(seeds = [SPIKE_PROFILE_SEED, run.player.as_ref()], bump)]
    pub profile: Account<'info, SpikeProfile>,
}

#[commit]
#[derive(Accounts)]
pub struct SpikeSettle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [SPIKE_RUN_SEED, run.player.as_ref()], bump)]
    pub run: Account<'info, SpikeRun>,
}

#[account]
#[derive(InitSpace)]
pub struct SpikeProfile {
    pub player: Pubkey,
    pub session: Pubkey,
    pub session_expiry: i64,
}

#[account]
#[derive(InitSpace)]
pub struct SpikeRun {
    pub player: Pubkey,
    pub taps_a: u32,
    pub taps_b: u32,
}

#[error_code]
pub enum SpikeError {
    #[msg("Signer is not the player or a live session key")]
    BadSession,
}
