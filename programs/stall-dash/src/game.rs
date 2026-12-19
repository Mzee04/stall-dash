//! Game rules on a Run. Pure functions of (state, move, clock), so the ER
//! instructions and the base-layer replay (`verify_run`, M3) share one rulebook.

use anchor_lang::prelude::*;

use crate::errors::StallError;
use crate::log::{pack, tenths_between, unpack, Op, MAX_MOVES};
use crate::market::*;
use crate::state::{phase, seed_source, Day, Run, RunLog, LAYOUT_VERSION};

/// A run that is never opened can be settled (profit = -stock cost) after this.
pub const ABANDON_SECONDS: i64 = 600;

/// The ER clock (whole seconds) enforces the 60 s shift. The replay also
/// checks the serving span from the log's own times, which come from ER slots
/// at a nominal 10 ms; real slots run about 1% long (60.2 s and 60.5 s spans
/// measured on 19 Dec 2026), so allow 3 s over.
pub const REPLAY_SLACK_TENTHS: u32 = 30;

/// The pace flag looks at runs with at least this many serving moves.
pub const PACE_MIN_MOVES: usize = 20;

/// What replaying a run's log gives.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Replay {
    pub revenue: u32,
    pub stock_cost: u32,
    pub profit: i32,
    pub served: u16,
    pub skipped: u16,
    pub binned: u16,
    pub moves: u16,
    /// Open to last move, in 1/10 s, by the log's slot times.
    pub serving_tenths: u32,
    /// Median gap between serving moves, in 1/10 s.
    pub median_gap: u16,
    /// Heuristic: near-constant gaps (middle half within 0.1 s) or a median
    /// gap of 0.1 s or less. Flagged runs rank below normal-pace runs.
    pub pace_flagged: bool,
}

fn mismatch(why: &str) -> Error {
    msg!("Replay mismatch: {}", why);
    error!(StallError::ReplayMismatch)
}

/// Replays a settled run's log from a fresh run on the Day's market, with the
/// same rules as the ER moves, and checks it ends exactly where the committed
/// run ended.
pub fn replay(day: &Day, run: &Run, log: &RunLog) -> Result<Replay> {
    require!(run.phase == phase::SETTLED, StallError::WrongPhase);
    if day.day != run.day || day.seed != run.seed || day.seed_source == seed_source::PENDING {
        return Err(mismatch("not this day's seed"));
    }
    if log.len != run.move_count || log.len as usize > MAX_MOVES {
        return Err(mismatch("log length"));
    }
    let mut r = Run::default();
    r.start(run.player, day, run.nonce, run.created_at, run.bump);

    let mut gaps = [0u16; MAX_MOVES];
    let mut n = 0usize;
    let mut serving_tenths = 0u32;
    for i in 0..log.len as usize {
        let (op, arg, dt) = unpack(log.word(i));
        let op = op.ok_or_else(|| mismatch("unknown move"))?;
        let serving = r.phase == phase::OPEN;
        // Same rules as on the ER; the clock is checked from the log's times below.
        if r.apply(op, arg, run.opened_at).is_err() {
            msg!("Replay: move {} ({:?} {}) breaks the rules", i, op, arg);
            return Err(mismatch("a move breaks the rules"));
        }
        if serving {
            serving_tenths += dt as u32;
            gaps[n] = dt;
            n += 1;
        }
    }
    if serving_tenths > SHIFT_SECONDS as u32 * 10 + REPLAY_SLACK_TENTHS {
        return Err(mismatch("serving moves run past the 60 s shift"));
    }
    if (r.phase == phase::OPEN) != (run.opened_at != 0) {
        return Err(mismatch("open"));
    }
    let profit = r.revenue as i32 - r.stock_cost as i32;
    let same = r.revenue == run.revenue
        && r.stock_cost == run.stock_cost
        && profit == run.profit
        && r.basket == run.basket
        && r.stock == run.stock
        && r.served == run.served
        && r.skipped == run.skipped
        && r.binned == run.binned;
    if !same {
        return Err(mismatch("result"));
    }

    let gaps = &mut gaps[..n];
    gaps.sort_unstable();
    let q = |num: usize, den: usize| if n == 0 { 0 } else { gaps[(n - 1) * num / den] };
    let median_gap = q(1, 2);
    let pace_flagged = n >= PACE_MIN_MOVES && (median_gap <= 1 || q(3, 4) - q(1, 4) <= 1);
    Ok(Replay {
        revenue: r.revenue,
        stock_cost: r.stock_cost,
        profit,
        served: r.served,
        skipped: r.skipped,
        binned: r.binned,
        moves: log.len,
        serving_tenths,
        median_gap,
        pace_flagged,
    })
}

/// Nicknames: 1 to 16 bytes of letters, digits, space, dot, dash or
/// underscore, not starting with a space, zero-padded.
pub fn valid_nickname(name: &[u8; 16]) -> bool {
    let len = name.iter().position(|b| *b == 0).unwrap_or(16);
    len > 0
        && name[0] != b' '
        && name[..len].iter().all(|b| b.is_ascii_alphanumeric() || b" ._-".contains(b))
        && name[len..].iter().all(|b| *b == 0)
}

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
        seed[..6].copy_from_slice(&prices.map(|p| p.wrapping_sub(crate::market::PRICE_MIN)));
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
            price_rule: crate::market::PRICE_RULE,
            reserved: [0; 63],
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

    /// Plays moves through apply + record (as the ER does), one slot step apart.
    fn play(run: &mut Run, log: &mut RunLog, moves: &[(Op, u8)], now: i64, slot: &mut u64, step: u64) {
        for (op, arg) in moves {
            run.check_seq(run.move_count).unwrap();
            run.apply(*op, *arg, now).unwrap();
            run.record(log, *op, *arg, now, *slot);
            *slot += step;
        }
    }

    fn played_combo_run(step: u64) -> (Day, Run, RunLog) {
        let day = day_with([2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 1], 201);
        let mut run = new_run(&day);
        let mut log = RunLog { run: Pubkey::default(), len: 0, bump: 0, moves: [0; LOG_BYTES] };
        let mut slot = 1_000u64;
        let mut moves = vec![];
        for ing in [SKEWER, CHILI, RICE, TEA] {
            moves.push((Op::BuyUp, ing));
            moves.push((Op::BuyUp, ing));
        }
        moves.push((Op::Open, 0));
        for _ in 0..2 {
            for ing in [SKEWER, CHILI, RICE, TEA] {
                moves.push((Op::Add, ing));
            }
            moves.push((Op::Serve, 1));
        }
        for _ in 0..15 {
            moves.push((Op::Skip, 0));
        }
        play(&mut run, &mut log, &moves, T0, &mut slot, step);
        run.settle(T0 + 60).unwrap();
        (day, run, log)
    }

    #[test]
    fn replay_matches_a_played_run() {
        let (day, run, log) = played_combo_run(40); // 0.4 s apart
        let r = replay(&day, &run, &log).unwrap();
        assert_eq!((r.revenue, r.stock_cost, r.profit, r.served, r.skipped, r.moves), (52, 36, 16, 2, 15, 34));
        assert_eq!((r.median_gap, r.serving_tenths), (4, 25 * 4));
        assert!(r.pace_flagged); // 25 serving moves exactly 0.4 s apart
    }

    #[test]
    fn replay_rejects_tampering() {
        let (day, run, log) = played_combo_run(40);
        // A tampered log: one skip turned into a serve.
        let mut bad = RunLog { run: log.run, len: log.len, bump: 0, moves: log.moves };
        let i = 30usize;
        let (_, arg, dt) = unpack(bad.word(i));
        bad.moves[i * 2..i * 2 + 2].copy_from_slice(&pack(Op::Serve, arg, dt).to_le_bytes());
        assert_eq!(code(replay(&day, &run, &bad).map(|_| ())), e(StallError::ReplayMismatch));
        // A tampered result.
        let mut rich = run.clone();
        rich.revenue += 100;
        rich.profit += 100;
        assert_eq!(code(replay(&day, &rich, &log).map(|_| ())), e(StallError::ReplayMismatch));
        // Another day's seed.
        let mut other = day_with([2, 3, 4, 5, 6, 8], [0, 0, 0, 0, 0, 1], 201);
        other.seed[31] = 9;
        assert_eq!(code(replay(&other, &run, &log).map(|_| ())), e(StallError::ReplayMismatch));
        // A shorter log.
        let mut short = RunLog { run: log.run, len: log.len - 1, bump: 0, moves: log.moves };
        short.len = log.len - 1;
        assert_eq!(code(replay(&day, &run, &short).map(|_| ())), e(StallError::ReplayMismatch));
        // Not settled yet.
        let mut live = run.clone();
        live.phase = phase::OPEN;
        assert_eq!(code(replay(&day, &live, &log).map(|_| ())), e(StallError::WrongPhase));
    }

    #[test]
    fn replay_checks_the_serving_span() {
        // 25 serving moves 2.6 s apart = 65 s by the log, over 60 s + 3 s slack.
        let (day, run, log) = played_combo_run(260);
        assert_eq!(code(replay(&day, &run, &log).map(|_| ())), e(StallError::ReplayMismatch));
        // 2.5 s apart = 62.5 s: inside the slack.
        let (day, run, log) = played_combo_run(250);
        assert_eq!(replay(&day, &run, &log).unwrap().serving_tenths, 625);
    }

    #[test]
    fn pace_flag_is_off_for_uneven_gaps() {
        let day = day_with([2, 3, 4, 5, 6, 7], [1, 0, 0, 0, 0, 0], 201);
        let mut run = new_run(&day);
        let mut log = RunLog { run: Pubkey::default(), len: 0, bump: 0, moves: [0; LOG_BYTES] };
        let mut slot = 0u64;
        play(&mut run, &mut log, &[(Op::Open, 0)], T0, &mut slot, 10);
        for i in 0..30u64 {
            // Gaps of 0.2 to 1.1 s, like a person reading tickets.
            play(&mut run, &mut log, &[(Op::Skip, 0)], T0, &mut slot, 20 + (i * 37) % 90);
        }
        run.settle(T0 + 60).unwrap();
        let r = replay(&day, &run, &log).unwrap();
        assert!(!r.pace_flagged, "{r:?}");
    }

    #[test]
    fn board_keeps_the_best_twenty() {
        use crate::state::{Board, BoardEntry, BOARD_SIZE};
        use anchor_lang::Space;
        let mut b = Board { version: 1, day: 20261219, seed_source: 1, verified_runs: 0, bump: 0, reserved: [0; 32], entries: vec![] };
        assert_eq!(Board::INIT_SPACE, 1 + 4 + 1 + 4 + 1 + 32 + 4 + BOARD_SIZE * BoardEntry::INIT_SPACE);
        let entry = |profit: i32, flagged: bool, at: i64| BoardEntry { profit, pace_flagged: flagged, verified_at: at, ..Default::default() };
        assert_eq!(b.insert(entry(10, false, 1)), Some(1));
        assert_eq!(b.insert(entry(30, false, 2)), Some(1));
        assert_eq!(b.insert(entry(99, true, 3)), Some(3)); // flagged pace ranks below
        assert_eq!(b.insert(entry(10, false, 4)), Some(3)); // tie: the earlier run stays ahead
        assert_eq!(b.entries.len(), 4);
        for i in 0..30 {
            b.insert(entry(-50 + i, false, 10 + i as i64));
        }
        assert_eq!(b.entries.len(), BOARD_SIZE);
        let profits: Vec<i32> = b.entries.iter().map(|e| e.profit).collect();
        assert_eq!(&profits[..4], &[30, 10, 10, -21]);
        assert!(b.entries.windows(2).all(|w| !Board::better_for_test(&w[1], &w[0])));
        assert_eq!(b.insert(entry(-100, false, 99)), None);
        assert_eq!(b.entries[BOARD_SIZE - 1].profit, -37);
    }

    #[test]
    fn nicknames() {
        let n = |s: &str| {
            let mut a = [0u8; 16];
            a[..s.len()].copy_from_slice(s.as_bytes());
            a
        };
        assert!(valid_nickname(&n("Toyyib")));
        assert!(valid_nickname(&n("night_owl-2.0 x")));
        assert!(!valid_nickname(&n("")));
        assert!(!valid_nickname(&n(" lead")));
        assert!(!valid_nickname(&n("<script>")));
        let mut gap = n("ab");
        gap[5] = b'c';
        assert!(!valid_nickname(&gap));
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
