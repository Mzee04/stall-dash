//! Stall Dash: a 60-second night-market stall game.
//!
//! Base layer (Solana devnet): Config and the STALL mint, the daily market
//! (Day, seeded by MagicBlock VRF or a visible fallback), the player's Stall,
//! and creating and delegating each Run and its RunLog.
//!
//! Ephemeral Rollup (devnet-us): every move of a shift (buy, open, add, serve,
//! bin, skip), signed by a session key, then `settle`, which commits Run and
//! RunLog back to Solana and undelegates them.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;
use ephemeral_rollups_sdk::vrf::instructions::{
    create_request_randomness_ix_const, RequestRandomnessParams,
};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;
use session_keys::{session_auth_or, SessionError};

pub mod contexts;
pub mod errors;
pub mod game;
pub mod log;
pub mod market;
pub mod state;
pub mod vrf;

pub use contexts::*;
pub use vrf::*;

use errors::StallError;
use log::Op;
use market::{calendar, FIXED_FALLBACK_SEED};
use state::*;

declare_id!("8B11cJYsu7RdsNGkhiYSoht4WYgc6UYYF9KMEaMrQaEG");

#[ephemeral]
#[program]
pub mod stall_dash {
    use super::*;

    // ------------------------------------------------------------ config

    /// Once, by the admin: Config and the STALL mint.
    pub fn init_config(ctx: Context<InitConfig>, sponsor: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.version = LAYOUT_VERSION;
        c.admin = ctx.accounts.admin.key();
        c.sponsor = sponsor;
        c.mint = ctx.accounts.mint.key();
        c.paused = false;
        c.vrf_days = [0; VRF_DAY_RING];
        c.vrf_days_next = 0;
        c.bump = ctx.bumps.config;
        c.mint_bump = ctx.bumps.mint;
        Ok(())
    }

    pub fn set_config(ctx: Context<SetConfig>, sponsor: Pubkey, paused: bool) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.sponsor = sponsor;
        c.paused = paused;
        Ok(())
    }

    // ------------------------------------------------------------ day market

    /// Anyone (the sponsor, normally) opens today's or tomorrow's Day, UTC.
    pub fn create_day(ctx: Context<CreateDay>, day_id: u32) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let days = calendar::days_from_yyyymmdd(day_id).ok_or(StallError::BadDay)?;
        let today = now.div_euclid(86_400);
        require!(days == today || days == today + 1, StallError::BadDay);
        let d = &mut ctx.accounts.day;
        d.version = LAYOUT_VERSION;
        d.day = day_id;
        d.prev_day = calendar::yyyymmdd_from_days(days - 1);
        d.seed = [0; 32];
        d.seed_source = seed_source::PENDING;
        d.fallback_from = 0;
        d.request_count = 0;
        d.last_request_at = 0;
        d.created_at = now;
        d.seeded_at = 0;
        d.prices = [0; market::INGREDIENTS];
        d.demand = [0; market::DISHES];
        d.crowd_size = 0;
        d.runs = 0;
        d.bump = ctx.bumps.day;
        Ok(())
    }

    /// Ask MagicBlock VRF for the day's seed. Retries are allowed after 10
    /// minutes without a callback, up to 4 requests in all.
    pub fn request_day_seed(ctx: Context<RequestDaySeed>, day_id: u32) -> Result<()> {
        let clock = Clock::get()?;
        let day = &ctx.accounts.day;
        require!(day.seed_source == seed_source::PENDING, StallError::AlreadySeeded);
        require!(day.request_count < MAX_VRF_REQUESTS, StallError::TooManyRequests);
        require!(
            day.request_count == 0 || clock.unix_timestamp >= day.last_request_at + VRF_RETRY_SECONDS,
            StallError::RetryTooSoon
        );

        let mut caller_seed = day.key().to_bytes();
        for (b, x) in caller_seed.iter_mut().zip(
            day_id
                .to_le_bytes()
                .into_iter()
                .chain([day.request_count])
                .chain(clock.slot.to_le_bytes()),
        ) {
            *b ^= x;
        }
        let ix = create_request_randomness_ix_const(
            RequestRandomnessParams {
                payer: ctx.accounts.payer.key(),
                oracle_queue: ctx.accounts.oracle_queue.key(),
                callback_program_id: crate::ID,
                callback_discriminator: crate::instruction::SeedDay::DISCRIMINATOR.to_vec(),
                caller_seed,
                accounts_metas: Some(vec![
                    SerializableAccountMeta { pubkey: day.key(), is_signer: false, is_writable: true },
                    SerializableAccountMeta {
                        pubkey: ctx.accounts.config.key(),
                        is_signer: false,
                        is_writable: true,
                    },
                ]),
                callback_args: Some(day_id.to_le_bytes().to_vec()),
            },
            PROGRAM_IDENTITY,
        );
        ctx.accounts.send_request(&ix)?;

        let day = &mut ctx.accounts.day;
        day.request_count += 1;
        day.last_request_at = clock.unix_timestamp;
        msg!("VRF request {} for day {}", day.request_count, day_id);
        Ok(())
    }

    /// VRF callback. Stale or duplicate callbacks are ignored, not errors.
    pub fn seed_day(ctx: Context<SeedDay>, randomness: [u8; 32], day_id: u32) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let day = &mut ctx.accounts.day;
        if day.day != day_id || day.seed_source != seed_source::PENDING || day.request_count == 0 {
            msg!("Ignored VRF callback for day {}: not pending", day_id);
            return Ok(());
        }
        apply_seed(day, randomness, seed_source::VRF, 0, now);
        ctx.accounts.config.remember_vrf_day(day_id);
        msg!("Day {} seeded by VRF; prices {:?}", day_id, day.prices);
        Ok(())
    }

    /// Visible fallback when VRF has not answered: reuse the latest earlier
    /// VRF day's seed, or the fixed published seed if there is none. Never a
    /// browser or server RNG.
    pub fn use_fallback_seed(ctx: Context<UseFallbackSeed>, day_id: u32) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let day = &ctx.accounts.day;
        require!(day.seed_source == seed_source::PENDING, StallError::AlreadySeeded);
        let since = if day.request_count > 0 { day.last_request_at } else { day.created_at };
        require!(now >= since + FALLBACK_AFTER_SECONDS, StallError::FallbackTooSoon);

        let (seed, from) = match ctx.accounts.config.latest_vrf_day_before(day_id) {
            Some(src) => {
                let s = ctx.accounts.source_day.as_ref().ok_or(StallError::BadFallbackSource)?;
                require!(s.day == src && s.seed_source == seed_source::VRF, StallError::BadFallbackSource);
                let pda = Pubkey::create_program_address(
                    &[DAY_SEED, &src.to_le_bytes(), &[s.bump]],
                    &crate::ID,
                )
                .map_err(|_| StallError::BadFallbackSource)?;
                require_keys_eq!(pda, s.key(), StallError::BadFallbackSource);
                (s.seed, src)
            }
            None => (FIXED_FALLBACK_SEED, 0),
        };
        apply_seed(&mut ctx.accounts.day, seed, seed_source::FALLBACK, from, now);
        msg!("Day {} uses FALLBACK seed (from day {}, 0 = fixed seed)", day_id, from);
        Ok(())
    }

    // ------------------------------------------------------------ run setup

    /// Creates the player's Stall if needed, then a Run and RunLog for today.
    pub fn create_run(ctx: Context<CreateRun>, day_id: u32, nonce: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = &mut *ctx.accounts;
        require!(!a.config.paused, StallError::Paused);
        require!(a.day.seed_source != seed_source::PENDING, StallError::DayNotSeeded);
        require!(calendar::yyyymmdd_from_unix(now) == day_id, StallError::BadDay);

        let stall = &mut a.stall;
        if stall.version == 0 {
            stall.version = LAYOUT_VERSION;
            stall.player = a.player.key();
            stall.created_at = now;
            stall.bump = ctx.bumps.stall;
        }
        let expected = if stall.nonce_day == day_id { stall.next_nonce } else { 0 };
        require!(nonce == expected, StallError::BadNonce);
        stall.nonce_day = day_id;
        stall.next_nonce = nonce.checked_add(1).ok_or(StallError::TooManyRuns)?;

        a.run.start(a.player.key(), &a.day, nonce, now, ctx.bumps.run);
        a.log.run = a.run.key();
        a.log.len = 0;
        a.log.bump = ctx.bumps.log;
        a.day.runs += 1;
        Ok(())
    }

    /// Hands Run and RunLog to the ER validator (first remaining account).
    pub fn delegate_run(ctx: Context<DelegateRun>, day_id: u32, nonce: u8) -> Result<()> {
        {
            let info = ctx.accounts.run.to_account_info();
            require_keys_eq!(*info.owner, crate::ID, StallError::NotDelegatable);
            let data = info.try_borrow_data()?;
            let run = Run::try_deserialize(&mut &data[..])?;
            require!(
                run.phase == phase::BUYING && run.move_count == 0,
                StallError::NotDelegatable
            );
        }
        let validator = ctx.remaining_accounts.first().map(|v| v.key());
        let player = ctx.accounts.player.key();
        let day_le = day_id.to_le_bytes();
        let nonce_b = [nonce];
        ctx.accounts.delegate_run(
            &ctx.accounts.payer,
            &[RUN_SEED, player.as_ref(), &day_le, &nonce_b],
            DelegateConfig { validator, ..Default::default() },
        )?;
        let run_key = ctx.accounts.run.key();
        ctx.accounts.delegate_log(
            &ctx.accounts.payer,
            &[LOG_SEED, run_key.as_ref()],
            DelegateConfig { validator, ..Default::default() },
        )?;
        Ok(())
    }

    // ------------------------------------------------------------ ER moves
    // `seq` is the run's move count before this move: moves apply in order,
    // and two identical taps still make two different transactions.

    #[session_auth_or(ctx.accounts.run.player == ctx.accounts.signer.key(), StallError::NotYourRun)]
    pub fn buy_stock(ctx: Context<Move>, seq: u16, ingredient: u8, up: bool) -> Result<()> {
        play(ctx.accounts, seq, if up { Op::BuyUp } else { Op::BuyDown }, ingredient)
    }

    #[session_auth_or(ctx.accounts.run.player == ctx.accounts.signer.key(), StallError::NotYourRun)]
    pub fn open_stall(ctx: Context<Move>, seq: u16) -> Result<()> {
        play(ctx.accounts, seq, Op::Open, 0)
    }

    #[session_auth_or(ctx.accounts.run.player == ctx.accounts.signer.key(), StallError::NotYourRun)]
    pub fn add_ingredient(ctx: Context<Move>, seq: u16, ingredient: u8) -> Result<()> {
        play(ctx.accounts, seq, Op::Add, ingredient)
    }

    #[session_auth_or(ctx.accounts.run.player == ctx.accounts.signer.key(), StallError::NotYourRun)]
    pub fn serve(ctx: Context<Move>, seq: u16, slot: u8) -> Result<()> {
        play(ctx.accounts, seq, Op::Serve, slot)
    }

    #[session_auth_or(ctx.accounts.run.player == ctx.accounts.signer.key(), StallError::NotYourRun)]
    pub fn bin(ctx: Context<Move>, seq: u16) -> Result<()> {
        play(ctx.accounts, seq, Op::Bin, 0)
    }

    #[session_auth_or(ctx.accounts.run.player == ctx.accounts.signer.key(), StallError::NotYourRun)]
    pub fn skip(ctx: Context<Move>, seq: u16, slot: u8) -> Result<()> {
        play(ctx.accounts, seq, Op::Skip, slot)
    }

    /// After 60 s (ER clock): profit = revenue - stock cost, then commit Run
    /// and RunLog to Solana and undelegate them. Anyone can call it.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        ctx.accounts.run.settle(now)?;
        // Write the new state before the commit reads the account.
        ctx.accounts.run.exit(&crate::ID)?;
        msg!(
            "Settled: revenue {} stock cost {} profit {} moves {}",
            ctx.accounts.run.revenue,
            ctx.accounts.run.stock_cost,
            ctx.accounts.run.profit,
            ctx.accounts.run.move_count
        );
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[
            ctx.accounts.run.to_account_info(),
            ctx.accounts.log.to_account_info(),
        ])
        .build_and_invoke()?;
        Ok(())
    }
}

fn play(a: &mut Move, seq: u16, op: Op, arg: u8) -> Result<()> {
    let clock = Clock::get()?;
    a.run.check_seq(seq)?;
    a.run.apply(op, arg, clock.unix_timestamp)?;
    a.run.record(&mut a.log, op, arg, clock.unix_timestamp, clock.slot);
    Ok(())
}

fn apply_seed(day: &mut Day, seed: [u8; 32], source: u8, from: u32, now: i64) {
    day.seed = seed;
    day.seed_source = source;
    day.fallback_from = from;
    day.seeded_at = now;
    day.prices = market::prices(&seed);
    day.demand = market::demand(&seed);
    day.crowd_size = market::crowd_size(&seed);
}
