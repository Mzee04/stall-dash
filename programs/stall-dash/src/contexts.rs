use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{Mint, Token, TokenAccount};
use ephemeral_rollups_sdk::anchor::{commit, delegate};
use session_keys::{Session, SessionTokenV2};

use crate::errors::StallError;
use crate::state::*;

/// The deployer (also the upgrade authority) sets up Config once.
pub const ADMIN: Pubkey = Pubkey::from_str_const("211Kkz9sLtxVKoMLmuRUvjziHckKBs8yNinm5qnU9kmp");

// ---------------------------------------------------------------- base layer

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut, address = ADMIN @ StallError::NotAdmin)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, Config>>,
    /// STALL: classic SPL token, 0 decimals, mint authority = Config PDA.
    #[account(
        init,
        payer = admin,
        seeds = [MINT_SEED],
        bump,
        mint::decimals = 0,
        mint::authority = config,
    )]
    pub mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ StallError::NotAdmin)]
    pub config: Box<Account<'info, Config>>,
}

#[derive(Accounts)]
#[instruction(day_id: u32)]
pub struct CreateDay<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Day::INIT_SPACE,
        seeds = [DAY_SEED, &day_id.to_le_bytes()], bump)]
    pub day: Box<Account<'info, Day>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(day_id: u32)]
pub struct UseFallbackSeed<'info> {
    #[account(mut, seeds = [DAY_SEED, &day_id.to_le_bytes()], bump = day.bump)]
    pub day: Box<Account<'info, Day>>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    /// The latest earlier VRF day that Config remembers, if any.
    pub source_day: Option<Box<Account<'info, Day>>>,
}

/// The sponsor pays; the player's burner key signs, so nobody can open runs
/// for someone else.
#[derive(Accounts)]
#[instruction(day_id: u32, nonce: u8)]
pub struct CreateRun<'info> {
    #[account(mut)]
    pub sponsor: Signer<'info>,
    pub player: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [DAY_SEED, &day_id.to_le_bytes()], bump = day.bump)]
    pub day: Box<Account<'info, Day>>,
    #[account(init_if_needed, payer = sponsor, space = 8 + Stall::INIT_SPACE,
        seeds = [STALL_SEED, player.key().as_ref()], bump)]
    pub stall: Box<Account<'info, Stall>>,
    #[account(init, payer = sponsor, space = 8 + Run::INIT_SPACE,
        seeds = [RUN_SEED, player.key().as_ref(), &day_id.to_le_bytes(), &[nonce]], bump)]
    pub run: Box<Account<'info, Run>>,
    #[account(init, payer = sponsor, space = 8 + RunLog::INIT_SPACE,
        seeds = [LOG_SEED, run.key().as_ref()], bump)]
    pub log: Box<Account<'info, RunLog>>,
    pub system_program: Program<'info, System>,
}

/// Delegates Run and RunLog to the ER validator passed as the first remaining
/// account. Only the player can delegate, and only a fresh run.
#[delegate]
#[derive(Accounts)]
#[instruction(day_id: u32, nonce: u8)]
pub struct DelegateRun<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub player: Signer<'info>,
    /// CHECK: the run PDA (seeds checked); its state is checked in the handler.
    #[account(mut, del,
        seeds = [RUN_SEED, player.key().as_ref(), &day_id.to_le_bytes(), &[nonce]], bump)]
    pub run: UncheckedAccount<'info>,
    /// CHECK: the run's log PDA (seeds checked).
    #[account(mut, del, seeds = [LOG_SEED, run.key().as_ref()], bump)]
    pub log: UncheckedAccount<'info>,
}

/// Base layer, once a settled run is back on Solana. Anyone can send it.
#[derive(Accounts)]
pub struct VerifyRun<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Only this program can write a Run, so the owner check (Account) is the
    /// first line against a forged score; the seeds tie it to its player and day.
    #[account(mut,
        seeds = [RUN_SEED, run.player.as_ref(), &run.day.to_le_bytes(), &[run.nonce]], bump = run.bump)]
    pub run: Box<Account<'info, Run>>,
    #[account(seeds = [LOG_SEED, run.key().as_ref()], bump = log.bump,
        constraint = log.run == run.key() @ StallError::NotYourRun)]
    pub log: Box<Account<'info, RunLog>>,
    #[account(seeds = [DAY_SEED, &run.day.to_le_bytes()], bump = day.bump)]
    pub day: Box<Account<'info, Day>>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, seeds = [STALL_SEED, run.player.as_ref()], bump = stall.bump)]
    pub stall: Box<Account<'info, Stall>>,
    #[account(init_if_needed, payer = payer, space = 8 + Board::INIT_SPACE,
        seeds = [BOARD_SEED, &run.day.to_le_bytes()], bump)]
    pub board: Box<Account<'info, Board>>,
    #[account(mut, address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    /// CHECK: the run's player (address checked); owner of the share account.
    #[account(address = run.player @ StallError::NotYourRun)]
    pub player: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = payer,
        associated_token::mint = mint,
        associated_token::authority = player,
        associated_token::token_program = token_program)]
    pub player_shares: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

/// Read-only replay of a settled run (for "Re-check this run").
#[derive(Accounts)]
pub struct CheckRun<'info> {
    #[account(seeds = [RUN_SEED, run.player.as_ref(), &run.day.to_le_bytes(), &[run.nonce]], bump = run.bump)]
    pub run: Box<Account<'info, Run>>,
    #[account(seeds = [LOG_SEED, run.key().as_ref()], bump = log.bump,
        constraint = log.run == run.key() @ StallError::NotYourRun)]
    pub log: Box<Account<'info, RunLog>>,
    #[account(seeds = [DAY_SEED, &run.day.to_le_bytes()], bump = day.bump)]
    pub day: Box<Account<'info, Day>>,
}

/// The player's burner key signs; the sponsor only pays the fee.
#[derive(Accounts)]
pub struct UpgradeStall<'info> {
    pub player: Signer<'info>,
    #[account(mut, seeds = [STALL_SEED, player.key().as_ref()], bump = stall.bump)]
    pub stall: Box<Account<'info, Stall>>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.mint)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut,
        associated_token::mint = mint,
        associated_token::authority = player,
        associated_token::token_program = token_program)]
    pub player_shares: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

/// The player's own Stall, signed by their burner key.
#[derive(Accounts)]
pub struct PlayerStall<'info> {
    pub player: Signer<'info>,
    #[account(mut, seeds = [STALL_SEED, player.key().as_ref()], bump = stall.bump)]
    pub stall: Box<Account<'info, Stall>>,
}

// ---------------------------------------------------------------- ER

/// Every game move. Signed by the player's session key (SessionTokenV2 from
/// MagicBlock session keys) or by the player's burner key itself.
#[derive(Accounts, Session)]
pub struct Move<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,
    #[account(mut)]
    pub run: Box<Account<'info, Run>>,
    #[account(mut, constraint = log.run == run.key() @ StallError::NotYourRun)]
    pub log: Box<Account<'info, RunLog>>,
    #[session(signer = signer, authority = run.player.key())]
    pub session_token: Option<Account<'info, SessionTokenV2>>,
}

/// Ends the shift and sends Run and RunLog back to Solana. Anyone can call it.
#[commit]
#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut)]
    pub run: Box<Account<'info, Run>>,
    #[account(mut, constraint = log.run == run.key() @ StallError::NotYourRun)]
    pub log: Box<Account<'info, RunLog>>,
}
