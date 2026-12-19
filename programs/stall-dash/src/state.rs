use anchor_lang::prelude::*;

use crate::log::LOG_BYTES;
use crate::market::{DISHES, INGREDIENTS, SLOTS};

pub const CONFIG_SEED: &[u8] = b"config";
pub const MINT_SEED: &[u8] = b"mint";
pub const DAY_SEED: &[u8] = b"day";
pub const STALL_SEED: &[u8] = b"stall";
pub const RUN_SEED: &[u8] = b"run";
pub const LOG_SEED: &[u8] = b"log";
pub const BOARD_SEED: &[u8] = b"board";

/// Runs kept on each day's board.
pub const BOARD_SIZE: usize = 20;

/// Stall upgrades bought by burning STALL: lanterns, signboard, awning colour.
pub const COSMETIC_PRICES: [u64; 3] = [50, 120, 250];

/// Layout version written into every account, so later changes can migrate.
pub const LAYOUT_VERSION: u8 = 1;

/// How many recent VRF-seeded days Config remembers for the fallback.
pub const VRF_DAY_RING: usize = 8;

pub mod seed_source {
    pub const PENDING: u8 = 0;
    pub const VRF: u8 = 1;
    pub const FALLBACK: u8 = 2;
}

pub mod phase {
    pub const BUYING: u8 = 0;
    pub const OPEN: u8 = 1;
    pub const SETTLED: u8 = 2;
}

/// Bits of `Run::finish_flags`, set by `verify_run` on the base layer.
pub mod finish {
    /// The log was replayed and matched; shares minted; on the Stall and the board.
    pub const VERIFIED: u8 = 1;
    /// Move gaps were near-constant or very fast (a heuristic, not proof of a bot).
    pub const PACE_FLAGGED: u8 = 2;
}

/// ["config"]: one per program.
#[account]
#[derive(InitSpace)]
pub struct Config {
    pub version: u8,
    pub admin: Pubkey,
    pub sponsor: Pubkey,
    /// STALL mint (PDA ["mint"]), mint authority = this Config PDA.
    pub mint: Pubkey,
    pub paused: bool,
    /// Most recent days whose seed came from VRF (0 = empty), newest written last.
    pub vrf_days: [u32; VRF_DAY_RING],
    pub vrf_days_next: u8,
    pub bump: u8,
    pub mint_bump: u8,
    pub reserved: [u8; 64],
}

impl Config {
    pub fn remember_vrf_day(&mut self, day: u32) {
        if self.vrf_days.contains(&day) {
            return;
        }
        let i = self.vrf_days_next as usize % VRF_DAY_RING;
        self.vrf_days[i] = day;
        self.vrf_days_next = ((i + 1) % VRF_DAY_RING) as u8;
    }

    /// The latest remembered VRF day strictly before `day`.
    pub fn latest_vrf_day_before(&self, day: u32) -> Option<u32> {
        self.vrf_days.iter().copied().filter(|d| *d != 0 && *d < day).max()
    }
}

/// ["day", yyyymmdd u32 LE]: the day's market.
#[account]
#[derive(InitSpace)]
pub struct Day {
    pub version: u8,
    /// yyyymmdd, UTC.
    pub day: u32,
    /// The day before, as yyyymmdd (for the chalkboard's up/down arrows).
    pub prev_day: u32,
    pub seed: [u8; 32],
    /// 0 pending, 1 VRF, 2 fallback.
    pub seed_source: u8,
    /// For a fallback day: the VRF day whose seed was reused, or 0 for the
    /// fixed published seed.
    pub fallback_from: u32,
    pub request_count: u8,
    pub last_request_at: i64,
    pub created_at: i64,
    pub seeded_at: i64,
    pub prices: [u8; INGREDIENTS],
    pub demand: [u8; DISHES],
    pub crowd_size: u8,
    /// Runs created on this day.
    pub runs: u32,
    pub bump: u8,
    /// Which price rule set `prices` (market::PRICE_RULE): 0 for days seeded
    /// before 20 Dec 2026 (2..=8 coins), 1 after (3..=5 coins).
    pub price_rule: u8,
    /// Cut from 64 bytes when `price_rule` was added (same account size).
    pub reserved: [u8; 63],
}

/// ["stall", player]: the player's profile on the base layer.
#[account]
#[derive(InitSpace)]
pub struct Stall {
    pub version: u8,
    pub player: Pubkey,
    pub nickname: [u8; 16],
    pub lifetime_profit: i64,
    pub shifts: u32,
    pub cosmetics: u32,
    /// Day of `next_nonce`; the nonce restarts at 0 each day.
    pub nonce_day: u32,
    pub next_nonce: u8,
    pub created_at: i64,
    pub bump: u8,
    /// Best verified profit (valid once `shifts` > 0).
    pub best_profit: i32,
    /// Latest end-of-shift feedback: fun 1-5; clear in 5 s and would play
    /// again as 1 yes / 2 no; 0 = not answered.
    pub feedback_fun: u8,
    pub feedback_clear: u8,
    pub feedback_again: u8,
    pub feedback_at: i64,
    /// Cut from 64 bytes when the fields above were added (same account size).
    pub reserved: [u8; 49],
}

/// ["run", player, day u32 LE, nonce u8]: one shift. Created on Solana,
/// delegated to the ER for play, committed back by `settle`.
#[account]
#[derive(InitSpace, Default)]
pub struct Run {
    pub version: u8,
    pub player: Pubkey,
    pub day: u32,
    pub nonce: u8,
    pub seed_source: u8,
    pub phase: u8,
    /// Copied from Day at creation, so ER moves never need the Day account.
    pub seed: [u8; 32],
    pub prices: [u8; INGREDIENTS],
    pub demand: [u8; DISHES],
    pub crowd_size: u8,
    /// Units bought.
    pub basket: [u8; INGREDIENTS],
    /// Units left (set from the basket at open).
    pub stock: [u8; INGREDIENTS],
    /// Ingredients on the plate, as a bitmask.
    pub plate: u8,
    /// Dish id per customer slot, or EMPTY_SLOT.
    pub slots: [u8; SLOTS],
    /// Next customer number in the day's crowd.
    pub cursor: u8,
    pub stock_cost: u32,
    pub revenue: u32,
    /// revenue - stock_cost, written at settle.
    pub profit: i32,
    pub served: u16,
    pub skipped: u16,
    pub binned: u16,
    pub move_count: u16,
    pub created_at: i64,
    pub opened_at: i64,
    pub settled_at: i64,
    pub last_move_at: i64,
    pub last_move_slot: u64,
    /// Base-layer finish steps done after settle (M3: mint, verify, board).
    pub finish_flags: u8,
    pub bump: u8,
    pub reserved: [u8; 32],
}

/// One verified run on a day's board.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace, Debug, PartialEq, Eq)]
pub struct BoardEntry {
    pub player: Pubkey,
    pub run: Pubkey,
    pub profit: i32,
    pub served: u16,
    pub moves: u16,
    pub pace_flagged: bool,
    pub verified_at: i64,
}

/// ["board", yyyymmdd u32 LE]: the day's top verified runs. Only `verify_run`
/// writes it, after replaying the run's log. A fallback day's board says so.
#[account]
#[derive(InitSpace)]
pub struct Board {
    pub version: u8,
    pub day: u32,
    /// The day's seed source (1 VRF, 2 fallback), so fallback boards stay apart.
    pub seed_source: u8,
    /// Every run verified this day, on the board or not.
    pub verified_runs: u32,
    pub bump: u8,
    pub reserved: [u8; 32],
    /// Best first: normal pace before flagged pace, then higher profit, then
    /// earlier. A Vec so Borsh builds it on the heap: a fixed array of 20 put
    /// a 5 KB frame on the 4 KB SBPF stack and corrupted the signer seeds.
    #[max_len(20)]
    pub entries: Vec<BoardEntry>,
}

impl Board {
    fn better(a: &BoardEntry, b: &BoardEntry) -> bool {
        (!a.pace_flagged, a.profit, -a.verified_at) > (!b.pace_flagged, b.profit, -b.verified_at)
    }

    #[cfg(test)]
    pub fn better_for_test(a: &BoardEntry, b: &BoardEntry) -> bool {
        Self::better(a, b)
    }

    /// Insert in order; returns the 1-based rank, or None if it did not make the board.
    pub fn insert(&mut self, e: BoardEntry) -> Option<u8> {
        let pos = self.entries.iter().position(|x| Self::better(&e, x)).unwrap_or(self.entries.len());
        if pos >= BOARD_SIZE {
            return None;
        }
        self.entries.insert(pos, e);
        self.entries.truncate(BOARD_SIZE);
        Some(pos as u8 + 1)
    }
}

/// ["log", run]: the packed move log, see `log.rs`.
#[account]
#[derive(InitSpace)]
pub struct RunLog {
    pub run: Pubkey,
    pub len: u16,
    pub bump: u8,
    pub moves: [u8; LOG_BYTES],
}

impl RunLog {
    pub fn push(&mut self, word: u16) {
        let i = self.len as usize * 2;
        self.moves[i..i + 2].copy_from_slice(&word.to_le_bytes());
        self.len += 1;
    }

    pub fn word(&self, i: usize) -> u16 {
        u16::from_le_bytes([self.moves[i * 2], self.moves[i * 2 + 1]])
    }
}
