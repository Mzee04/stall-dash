//! Game rules on a Run. Pure functions of (state, move, clock), so the ER
//! instructions and the base-layer replay (`verify_run`, M3) share one rulebook.

use anchor_lang::prelude::*;

use crate::errors::StallError;
use crate::log::{pack, tenths_between, Op, MAX_MOVES};
use crate::market::*;
use crate::state::{phase, Day, Run, RunLog, LAYOUT_VERSION};

/// A run that is never opened can be settled (profit = -stock cost) after this.
pub const ABANDON_SECONDS: i64 = 600;

impl Run {
    #[allow(clippy::too_many_arguments)]
    pub fn start(&mut self, player: Pubkey, day: &Day, nonce: u8, now: i64, bump: u8) {
        self.version = LAYOUT_VERSION;
        self.player = player;
        self.day = day.day;
        self.nonce = nonce;
        self.seed_source = day.seed_source;
        self.phase = phase::BUYING;
        self.seed = day.seed;
        self.prices = day.prices;
        self.demand = day.demand;
        self.crowd_size = day.crowd_size;
        self.basket = [0; INGREDIENTS];
        self.stock = [0; INGREDIENTS];
        self.plate = 0;
        self.slots = [EMPTY_SLOT; SLOTS];
        self.cursor = 0;
        self.stock_cost = 0;
        self.revenue = 0;
        self.profit = 0;
        self.served = 0;
        self.skipped = 0;
        self.binned = 0;
        self.move_count = 0;
        self.created_at = now;
        self.opened_at = 0;
        self.settled_at = 0;
        self.last_move_at = 0;
        self.last_move_slot = 0;
        self.finish_flags = 0;
        self.bump = bump;
    }

    /// Moves must arrive in the order the player made them.
    pub fn check_seq(&self, seq: u16) -> Result<()> {
        require!((self.move_count as usize) < MAX_MOVES, StallError::LogFull);
        require!(seq == self.move_count, StallError::BadSequence);
        Ok(())
    }

    /// Apply one move. `now` is the ER clock's unix time in seconds.
    pub fn apply(&mut self, op: Op, arg: u8, now: i64) -> Result<()> {
        match op {
            Op::BuyUp => self.buy(arg, true),
            Op::BuyDown => self.buy(arg, false),
            Op::Open => self.open(now),
            Op::Add => self.add(arg, now),
            Op::Serve => self.serve(arg, now),
            Op::Bin => self.bin(now),
            Op::Skip => self.skip(arg, now),
        }
    }

    /// Append the move to the log and advance the move clock.
    pub fn record(&mut self, log: &mut RunLog, op: Op, arg: u8, now: i64, slot: u64) {
        let dt = if self.move_count == 0 { 0 } else { tenths_between(self.last_move_slot, slot) };
        log.push(pack(op, arg, dt));
        self.move_count += 1;
        self.last_move_at = now;
        self.last_move_slot = slot;
    }

    fn buy(&mut self, ingredient: u8, up: bool) -> Result<()> {
        require!(self.phase == phase::BUYING, StallError::WrongPhase);
        require!((ingredient as usize) < INGREDIENTS, StallError::BadIngredient);
        let i = ingredient as usize;
        let price = self.prices[i] as u32;
        if up {
            require!(self.basket[i] < MAX_UNITS, StallError::MaxUnits);
            require!(self.stock_cost + price <= BUDGET, StallError::OverBudget);
            self.basket[i] += 1;
            self.stock_cost += price;
        } else {
            require!(self.basket[i] > 0, StallError::NothingToReturn);
            self.basket[i] -= 1;
            self.stock_cost -= price;
        }
        Ok(())
    }

    fn open(&mut self, now: i64) -> Result<()> {
        require!(self.phase == phase::BUYING, StallError::WrongPhase);
        self.phase = phase::OPEN;
        self.opened_at = now;
        self.stock = self.basket;
        for s in 0..SLOTS {
            self.slots[s] = self.next_customer();
        }
        Ok(())
    }

    fn require_serving(&self, now: i64) -> Result<()> {
        require!(self.phase == phase::OPEN, StallError::WrongPhase);
        require!(now < self.opened_at + SHIFT_SECONDS, StallError::ShiftOver);
        Ok(())
    }

    fn add(&mut self, ingredient: u8, now: i64) -> Result<()> {
        self.require_serving(now)?;
        require!((ingredient as usize) < INGREDIENTS, StallError::BadIngredient);
        let i = ingredient as usize;
        require!(self.plate & (1 << i) == 0, StallError::AlreadyOnPlate);
        require!(self.stock[i] > 0, StallError::OutOfStock);
        self.stock[i] -= 1;
        self.plate |= 1 << i;
        Ok(())
    }

    fn serve(&mut self, slot: u8, now: i64) -> Result<()> {
        self.require_serving(now)?;
        require!((slot as usize) < SLOTS, StallError::BadSlot);
        let dish = self.slots[slot as usize];
        require!(dish != EMPTY_SLOT, StallError::NoCustomer);
        require!(self.plate == RECIPES[dish as usize], StallError::WrongPlate);
        self.revenue += MENU_PRICES[dish as usize];
        self.served += 1;
        self.plate = 0;
        self.slots[slot as usize] = self.next_customer();
        Ok(())
    }

    fn bin(&mut self, now: i64) -> Result<()> {
        self.require_serving(now)?;
        require!(self.plate != 0, StallError::EmptyPlate);
        self.plate = 0;
        self.binned += 1;
        Ok(())
    }

    fn skip(&mut self, slot: u8, now: i64) -> Result<()> {
        self.require_serving(now)?;
        require!((slot as usize) < SLOTS, StallError::BadSlot);
        require!(self.slots[slot as usize] != EMPTY_SLOT, StallError::NoCustomer);
        self.skipped += 1;
        self.slots[slot as usize] = self.next_customer();
        Ok(())
    }

    fn next_customer(&mut self) -> u8 {
        if self.cursor >= self.crowd_size {
            return EMPTY_SLOT;
        }
        let dish = customer_dish(&self.seed, &self.demand, self.cursor);
        self.cursor += 1;
        dish
    }

    /// End the shift: after 60 s of serving, or after a never-opened run is
    /// abandoned. Profit is always revenue - stock cost.
    pub fn settle(&mut self, now: i64) -> Result<()> {
        match self.phase {
            phase::OPEN => {
                require!(now >= self.opened_at + SHIFT_SECONDS, StallError::ShiftNotOver)
            }
            phase::BUYING => {
                require!(now >= self.created_at + ABANDON_SECONDS, StallError::ShiftNotOver)
            }
            _ => return err!(StallError::WrongPhase),
        }
        self.profit = self.revenue as i32 - self.stock_cost as i32;
        self.phase = phase::SETTLED;
        self.settled_at = now;
        Ok(())
    }

    /// STALL to mint for this run: profit if positive, else nothing.
    pub fn shares_earned(&self) -> u64 {
        self.profit.max(0) as u64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::log::{unpack, LOG_BYTES};
    use crate::state::seed_source;

    const T0: i64 = 1_797_552_000;

    fn code(r: Result<()>) -> u32 {
        match r.expect_err("expected an error") {
            anchor_lang::error::Error::AnchorError(e) => e.error_code_number,
            other => panic!("unexpected {other:?}"),
        }
    }

    fn e(err: StallError) -> u32 {
        err.into()
    }

    fn day_with(prices: [u8; 6], demand: [u8; 6], crowd: u8) -> Day {
        let mut seed = [0u8; 32];
        seed[..6].copy_from_slice(&prices.map(|p| p - 2));
        Day {
            version: 1,
            day: 20261218,
            prev_day: 20261217,
            seed,
            seed_source: seed_source::VRF,
            fallback_from: 0,
            request_count: 1,
            last_request_at: T0,
            created_at: T0,
            seeded_at: T0,
            prices,
            demand,
            crowd_size: crowd,
            runs: 0,
            bump: 255,
            reserved: [0; 64],
        }
    }

    fn new_run(day: &Day) -> Run {
        let mut run = Run {
            version: 0,
            player: Pubkey::default(),
            day: 0,
            nonce: 0,
            seed_source: 0,
            phase: 9,
            seed: [0; 32],
            prices: [0; 6],
            demand: [0; 6],
            crowd_size: 0,
            basket: [0; 6],
            stock: [0; 6],
            plate: 0,
            slots: [0; 3],
            cursor: 0,
            stock_cost: 0,
            revenue: 0,
            profit: 0,
            served: 0,
            skipped: 0,
            binned: 0,
            move_count: 0,
            created_at: 0,
            opened_at: 0,
            settled_at: 0,
            last_move_at: 0,
            last_move_slot: 0,
            finish_flags: 0,
            bump: 0,
            reserved: [0; 32],
        };
        run.start(Pubkey::new_unique(), day, 0, T0, 254);
        run
    }

    /// A run whose crowd only orders `dish` (demand weight on that dish only).
    fn run_ordering(dish: usize) -> Run {
        let mut demand = [0u8; 6];
        demand[dish] = 1;
        new_run(&day_with([2, 3, 4, 5, 6, 7], demand, 40))
    }

    #[test]
    fn budget_is_enforced() {
        let mut run = new_run(&day_with([8; 6], [1; 6], 40));
        for _ in 0..12 {
            run.apply(Op::BuyUp, 0, T0).unwrap(); // 12 x 8 = 96
        }
        assert_eq!(run.stock_cost, 96);
        assert_eq!(code(run.apply(Op::BuyUp, 1, T0)), e(StallError::OverBudget));
        assert_eq!(code(run.apply(Op::BuyDown, 1, T0)), e(StallError::NothingToReturn));
        run.apply(Op::BuyDown, 0, T0).unwrap();
        assert_eq!((run.stock_cost, run.basket[0]), (88, 11));
        assert_eq!(code(run.apply(Op::BuyUp, 6, T0)), e(StallError::BadIngredient));
    }

    #[test]
    fn max_units_per_ingredient() {
        let mut run = new_run(&day_with([2; 6], [1; 6], 40));
        for _ in 0..30 {
            run.apply(Op::BuyUp, 3, T0).unwrap();
        }
        assert_eq!(code(run.apply(Op::BuyUp, 3, T0)), e(StallError::MaxUnits));
    }

    #[test]
    fn serve_rules() {
        let mut run = run_ordering(3); // Skewer plate: Skewer + Chili, 14 coins
        // Serving before open is rejected.
        assert_eq!(code(run.apply(Op::Serve, 0, T0)), e(StallError::WrongPhase));
        run.apply(Op::BuyUp, SKEWER, T0).unwrap();
        run.apply(Op::BuyUp, CHILI, T0).unwrap();
        run.apply(Op::Open, 0, T0).unwrap();
        assert_eq!(run.slots, [3, 3, 3]);
        // Buying after open is rejected.
        assert_eq!(code(run.apply(Op::BuyUp, 0, T0 + 1)), e(StallError::WrongPhase));
        // Wrong plate: only the skewer.
        run.apply(Op::Add, SKEWER, T0 + 1).unwrap();
        assert_eq!(code(run.apply(Op::Serve, 0, T0 + 1)), e(StallError::WrongPlate));
        assert_eq!(code(run.apply(Op::Add, SKEWER, T0 + 1)), e(StallError::AlreadyOnPlate));
        // Missing stock: no noodles bought.
        assert_eq!(code(run.apply(Op::Add, NOODLES, T0 + 1)), e(StallError::OutOfStock));
        // Wrong slot.
        run.apply(Op::Add, CHILI, T0 + 2).unwrap();
        assert_eq!(code(run.apply(Op::Serve, 3, T0 + 2)), e(StallError::BadSlot));
        run.apply(Op::Serve, 1, T0 + 2).unwrap();
        assert_eq!((run.revenue, run.served, run.plate, run.cursor), (14, 1, 0, 4));
    }

    #[test]
    fn bin_and_skip() {
        let mut run = run_ordering(0);
        run.apply(Op::BuyUp, TEA, T0).unwrap();
        run.apply(Op::Open, 0, T0).unwrap();
        assert_eq!(code(run.apply(Op::Bin, 0, T0)), e(StallError::EmptyPlate));
        run.apply(Op::Add, TEA, T0).unwrap();
        run.apply(Op::Bin, 0, T0).unwrap();
        assert_eq!((run.plate, run.binned, run.stock[TEA as usize]), (0, 1, 0));
        run.apply(Op::Skip, 2, T0).unwrap();
        assert_eq!((run.skipped, run.cursor), (1, 4));
    }

    #[test]
    fn line_never_runs_dry_within_the_move_cap() {
        // Smallest crowd, no stock bought, every move after open a skip.
        let mut run = run_ordering(0);
        run.crowd_size = crate::market::CROWD_MIN;
        run.apply(Op::Open, 0, T0).unwrap();
        run.move_count = 1; // apply() leaves counting to record()
        while (run.move_count as usize) < MAX_MOVES {
            let slot = (0..3).find(|i| run.slots[*i] != EMPTY_SLOT).expect("line ran dry");
            run.apply(Op::Skip, slot as u8, T0).unwrap();
            run.move_count += 1;
        }
        assert!(run.slots.iter().filter(|d| **d != EMPTY_SLOT).count() >= 2);
    }

    #[test]
    fn crowd_runs_out() {
        let mut run = run_ordering(0);
        run.apply(Op::Open, 0, T0).unwrap();
        for _ in 0..37 {
            run.apply(Op::Skip, 0, T0).unwrap();
        }
        // 3 seated + 37 skipped in slot 0 = all 40 customers drawn.
        assert_eq!(run.cursor, 40);
        run.apply(Op::Skip, 0, T0).unwrap();
        assert_eq!(run.slots[0], EMPTY_SLOT);
        assert_eq!(code(run.apply(Op::Skip, 0, T0)), e(StallError::NoCustomer));
        assert_eq!(code(run.apply(Op::Serve, 0, T0)), e(StallError::NoCustomer));
    }

    #[test]
    fn sixty_second_clock() {
        let mut run = run_ordering(0);
        run.apply(Op::BuyUp, TEA, T0).unwrap();
        run.apply(Op::Open, 0, T0 + 5).unwrap();
        run.apply(Op::Add, TEA, T0 + 64).unwrap(); // 59 s after open: allowed
        assert_eq!(code(run.apply(Op::Serve, 0, T0 + 65)), e(StallError::ShiftOver));
        assert_eq!(code(run.settle(T0 + 64)), e(StallError::ShiftNotOver));
        run.settle(T0 + 65).unwrap();
        assert_eq!(code(run.apply(Op::Bin, 0, T0 + 66)), e(StallError::WrongPhase));
        assert_eq!(code(run.settle(T0 + 66)), e(StallError::WrongPhase));
    }

    #[test]
    fn profit_math_and_losing_shift() {
        let mut run = run_ordering(5); // combo: Skewer + Chili + Rice + Tea, 26
        // Prices 2,3,4,5,6,7: skewer 4, chili 3, rice 6, tea 5 = 18 per combo.
        for ing in [SKEWER, CHILI, RICE, TEA] {
            run.apply(Op::BuyUp, ing, T0).unwrap();
            run.apply(Op::BuyUp, ing, T0).unwrap();
        }
        run.apply(Op::BuyUp, GREENS, T0).unwrap(); // 7, unsold
        assert_eq!(run.stock_cost, 43);
        run.apply(Op::Open, 0, T0).unwrap();
        for ing in [SKEWER, CHILI, RICE, TEA] {
            run.apply(Op::Add, ing, T0 + 1).unwrap();
        }
        run.apply(Op::Serve, 0, T0 + 1).unwrap();
        run.settle(T0 + 60).unwrap();
        assert_eq!((run.revenue, run.profit, run.shares_earned()), (26, -17, 0));

        let mut win = run_ordering(5);
        for ing in [SKEWER, CHILI, RICE, TEA] {
            win.apply(Op::BuyUp, ing, T0).unwrap();
            win.apply(Op::BuyUp, ing, T0).unwrap();
        }
        win.apply(Op::Open, 0, T0).unwrap();
        for _ in 0..2 {
            for ing in [SKEWER, CHILI, RICE, TEA] {
                win.apply(Op::Add, ing, T0 + 1).unwrap();
            }
            win.apply(Op::Serve, 0, T0 + 1).unwrap();
        }
        win.settle(T0 + 61).unwrap();
        assert_eq!((win.revenue, win.stock_cost, win.profit, win.shares_earned()), (52, 36, 16, 16));
    }

    #[test]
    fn abandoned_run_settles_after_timeout() {
        let mut run = run_ordering(0);
        run.apply(Op::BuyUp, TEA, T0).unwrap();
        assert_eq!(code(run.settle(T0 + 599)), e(StallError::ShiftNotOver));
        run.settle(T0 + 600).unwrap();
        assert_eq!(run.profit, -5);
    }

    #[test]
    fn sequence_and_log() {
        let mut run = run_ordering(0);
        let mut log = RunLog { run: Pubkey::default(), len: 0, bump: 0, moves: [0; LOG_BYTES] };
        assert_eq!(code(run.check_seq(1)), e(StallError::BadSequence));
        run.check_seq(0).unwrap();
        run.apply(Op::BuyUp, TEA, T0).unwrap();
        run.record(&mut log, Op::BuyUp, TEA, T0, 1_000);
        run.check_seq(1).unwrap();
        run.apply(Op::Open, 0, T0).unwrap();
        run.record(&mut log, Op::Open, 0, T0, 1_250);
        assert_eq!(unpack(log.word(0)), (Some(Op::BuyUp), TEA, 0));
        assert_eq!(unpack(log.word(1)), (Some(Op::Open), 0, 25));
        run.move_count = MAX_MOVES as u16;
        assert_eq!(code(run.check_seq(MAX_MOVES as u16)), e(StallError::LogFull));
    }
}
