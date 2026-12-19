//! The day's market, derived from one 32-byte seed (VRF or fallback).
//!
//! Everything here is pure and deterministic: the same seed always gives the
//! same prices, demand and crowd, on-chain and in the browser.
//!
//! Seed bytes used:
//!   0..6   wholesale prices, `price_i = 3 + (seed[i] mod 3)`  -> 3..=5 coins
//!          (price rule 1, from day 20261220; days seeded before used rule 0,
//!          `2 + (seed[i] mod 7)`, and keep the prices stored in their Day)
//!   6..12  demand weight per dish, `1 + (seed[6 + d] mod 9)`  -> 1..=9
//!   12     crowd size, `201 + (seed[12] mod 55)`             -> 201..=255 customers
//!   16..24 key for the customer sequence (splitmix64)

pub const INGREDIENTS: usize = 6;
pub const DISHES: usize = 6;
pub const SLOTS: usize = 3;

/// Shift budget in coins (free, the same for everyone).
pub const BUDGET: u32 = 100;
/// Most units of one ingredient a basket may hold.
pub const MAX_UNITS: u8 = 30;
/// Shift length, measured by the ER clock from `open_stall`.
pub const SHIFT_SECONDS: i64 = 60;

/// Rule 0 (launch, 2..=8 coins) let every dish sell at a loss on some days:
/// 19 Dec 2026 had no profitable dish. Rule 1 (3..=5 coins) keeps every dish
/// at or above cost on every possible draw (Tea breaks even at worst, the rest
/// keep 2+ coins), and a thoughtful basket earns about 30-80: see
/// scripts/tune-market.ts and docs/decisions.md. Each Day stores its prices
/// and `price_rule`, so runs on older days still replay.
pub const PRICE_RULE: u8 = 1;
pub const PRICE_MIN: u8 = 3;
pub const PRICE_SPREAD: u8 = 3;
pub const DEMAND_MIN: u8 = 1;
pub const DEMAND_SPREAD: u8 = 9;
// The line never runs dry: a shift has at most MAX_MOVES (200) moves, so at
// most 199 serves and skips after open_stall, and 3 + 199 customers drawn.
// A crowd of 201 to 255 keeps customers coming until the 60 s bell or the log
// cap. (M1 used 40 to 60, which ran out after about 17 to 33 s of play; see
// scripts/simulate-balance.ts and docs/decisions.md.)
pub const CROWD_MIN: u8 = 201;
pub const CROWD_SPREAD: u8 = 55;

/// Marks a customer slot with nobody in it (the day's crowd ran out).
pub const EMPTY_SLOT: u8 = u8::MAX;

// Ingredient ids.
pub const NOODLES: u8 = 0;
pub const CHILI: u8 = 1;
pub const SKEWER: u8 = 2;
pub const TEA: u8 = 3;
pub const RICE: u8 = 4;
pub const GREENS: u8 = 5;

pub const INGREDIENT_NAMES: [&str; INGREDIENTS] =
    ["Noodles", "Chili", "Skewer", "Tea", "Rice", "Greens"];

pub const DISH_NAMES: [&str; DISHES] = [
    "Tea",
    "Rice bowl",
    "Noodle bowl",
    "Skewer plate",
    "Chili noodles",
    "Night-market combo",
];

const fn bit(i: u8) -> u8 {
    1 << i
}

/// Each dish as a bitmask of ingredients. A plate is served when its mask
/// equals the ticket's recipe exactly.
pub const RECIPES: [u8; DISHES] = [
    bit(TEA),
    bit(RICE) | bit(GREENS),
    bit(NOODLES) | bit(GREENS),
    bit(SKEWER) | bit(CHILI),
    bit(NOODLES) | bit(CHILI) | bit(GREENS),
    bit(SKEWER) | bit(CHILI) | bit(RICE) | bit(TEA),
];

/// Fixed menu prices (the same every day).
pub const MENU_PRICES: [u32; DISHES] = [5, 12, 13, 14, 20, 26];

/// Published fallback seed, used only if no earlier day has a VRF seed.
/// Exactly these 32 ASCII bytes; also listed in JUDGES.md.
pub const FIXED_FALLBACK_SEED: [u8; 32] = *b"STALL-DASH-FIXED-FALLBACK-SEED-1";

pub fn prices(seed: &[u8; 32]) -> [u8; INGREDIENTS] {
    let mut out = [0u8; INGREDIENTS];
    for (i, p) in out.iter_mut().enumerate() {
        *p = PRICE_MIN + seed[i] % PRICE_SPREAD;
    }
    out
}

pub fn demand(seed: &[u8; 32]) -> [u8; DISHES] {
    let mut out = [0u8; DISHES];
    for (d, w) in out.iter_mut().enumerate() {
        *w = DEMAND_MIN + seed[6 + d] % DEMAND_SPREAD;
    }
    out
}

pub fn crowd_size(seed: &[u8; 32]) -> u8 {
    CROWD_MIN + seed[12] % CROWD_SPREAD
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

/// The dish ordered by customer number `index` (0-based) of the day.
/// Weighted by the day's demand, so popular dishes come up more often.
pub fn customer_dish(seed: &[u8; 32], demand: &[u8; DISHES], index: u8) -> u8 {
    let mut key = [0u8; 8];
    key.copy_from_slice(&seed[16..24]);
    let x = splitmix64(u64::from_le_bytes(key) ^ (index as u64 + 1).wrapping_mul(0xD6E8_FEB8_6659_FD93));
    let total: u64 = demand.iter().map(|w| *w as u64).sum();
    let mut r = x % total.max(1);
    for (d, w) in demand.iter().enumerate() {
        let w = *w as u64;
        if r < w {
            return d as u8;
        }
        r -= w;
    }
    (DISHES - 1) as u8
}

/// The three most wanted dishes, highest weight first (ties: lower dish id).
pub fn top_dishes(demand: &[u8; DISHES]) -> [u8; 3] {
    let mut ids = [0u8, 1, 2, 3, 4, 5];
    ids.sort_by(|a, b| demand[*b as usize].cmp(&demand[*a as usize]).then(a.cmp(b)));
    [ids[0], ids[1], ids[2]]
}

/// Calendar helpers. Days are UTC and written as yyyymmdd (e.g. 20261218).
pub mod calendar {
    /// Days since 1970-01-01 to (year, month, day). Howard Hinnant's algorithm.
    pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
        let z = z + 719_468;
        let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
        let doe = (z - era * 146_097) as u64;
        let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        let y = yoe as i64 + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
        let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
        (if m <= 2 { y + 1 } else { y }, m, d)
    }

    /// (year, month, day) to days since 1970-01-01.
    pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
        let y = if m <= 2 { y - 1 } else { y };
        let era = (if y >= 0 { y } else { y - 399 }) / 400;
        let yoe = (y - era * 400) as u64;
        let m = m as u64;
        let d = d as u64;
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe as i64 - 719_468
    }

    pub fn yyyymmdd_from_days(days: i64) -> u32 {
        let (y, m, d) = civil_from_days(days);
        (y as u32) * 10_000 + m * 100 + d
    }

    pub fn yyyymmdd_from_unix(ts: i64) -> u32 {
        yyyymmdd_from_days(ts.div_euclid(86_400))
    }

    /// Days since 1970-01-01 for a yyyymmdd value, or None if it is not a real date.
    pub fn days_from_yyyymmdd(v: u32) -> Option<i64> {
        let (y, m, d) = ((v / 10_000) as i64, (v / 100) % 100, v % 100);
        if !(2000..=2999).contains(&y) || !(1..=12).contains(&m) || !(1..=31).contains(&d) {
            return None;
        }
        let days = days_from_civil(y, m, d);
        (yyyymmdd_from_days(days) == v).then_some(days)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed_from(n: u64) -> [u8; 32] {
        let mut s = [0u8; 32];
        for (i, chunk) in s.chunks_mut(8).enumerate() {
            chunk.copy_from_slice(&splitmix64(n * 4 + i as u64).to_le_bytes());
        }
        s
    }

    #[test]
    fn prices_stay_in_range_and_are_deterministic() {
        for n in 0..2_000 {
            let s = seed_from(n);
            let p = prices(&s);
            assert_eq!(p, prices(&s));
            assert!(p.iter().all(|x| (3..=5).contains(x)), "{p:?}");
        }
        // Every price from 3 to 5 occurs.
        let mut seen = [false; 9];
        for n in 0..2_000 {
            for p in prices(&seed_from(n)) {
                seen[p as usize] = true;
            }
        }
        assert!(seen[3..=5].iter().all(|x| *x));
    }

    /// No day can sell a dish at a loss: over all 3^6 possible price draws,
    /// Tea at worst breaks even and every other dish keeps 2+ coins.
    #[test]
    fn every_possible_day_has_profitable_dishes() {
        let mut worst = [i32::MAX; DISHES];
        for code in 0..3u32.pow(6) {
            let mut p = [0u8; INGREDIENTS];
            let mut c = code;
            for x in p.iter_mut() {
                *x = PRICE_MIN + (c % 3) as u8;
                c /= 3;
            }
            for d in 0..DISHES {
                let cost: i32 = (0..INGREDIENTS as u8)
                    .filter(|i| RECIPES[d] & (1 << i) != 0)
                    .map(|i| p[i as usize] as i32)
                    .sum();
                worst[d] = worst[d].min(MENU_PRICES[d] as i32 - cost);
            }
        }
        assert_eq!(worst, [0, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn demand_and_crowd_in_range() {
        for n in 0..2_000 {
            let s = seed_from(n);
            assert!(demand(&s).iter().all(|w| (1..=9).contains(w)));
            assert!((201..=255).contains(&crowd_size(&s)));
        }
    }

    #[test]
    fn crowd_is_deterministic_and_follows_demand() {
        let s = seed_from(7);
        let d = demand(&s);
        let a: Vec<u8> = (0..60).map(|i| customer_dish(&s, &d, i)).collect();
        let b: Vec<u8> = (0..60).map(|i| customer_dish(&s, &d, i)).collect();
        assert_eq!(a, b);
        assert!(a.iter().all(|x| (*x as usize) < DISHES));
        // Heavier dishes come up more often over many customers.
        let w = [9u8, 1, 1, 1, 1, 1];
        let heavy = (0..=255u8).filter(|i| customer_dish(&s, &w, *i) == 0).count();
        assert!(heavy > 256 / 2, "heavy dish drawn {heavy} of 256");
    }

    #[test]
    fn top_dishes_orders_by_weight_then_id() {
        assert_eq!(top_dishes(&[1, 9, 3, 9, 2, 1]), [1, 3, 2]);
    }

    #[test]
    fn recipes_match_the_menu() {
        assert_eq!(RECIPES[0], 0b001000); // Tea
        assert_eq!(RECIPES[1], 0b110000); // Rice + Greens
        assert_eq!(RECIPES[2], 0b100001); // Noodles + Greens
        assert_eq!(RECIPES[3], 0b000110); // Skewer + Chili
        assert_eq!(RECIPES[4], 0b100011); // Noodles + Chili + Greens
        assert_eq!(RECIPES[5], 0b011110); // Skewer + Chili + Rice + Tea
    }

    #[test]
    fn calendar_round_trips() {
        use calendar::*;
        assert_eq!(yyyymmdd_from_unix(0), 19700101);
        // 2026-12-18 00:00:00 UTC
        assert_eq!(yyyymmdd_from_unix(1_797_552_000), 20261218);
        assert_eq!(yyyymmdd_from_unix(1_797_551_999), 20261217);
        assert_eq!(days_from_yyyymmdd(20261218), Some(1_797_552_000 / 86_400));
        assert_eq!(days_from_yyyymmdd(20260230), None);
        assert_eq!(days_from_yyyymmdd(20281301), None);
        assert_eq!(yyyymmdd_from_days(days_from_yyyymmdd(20270101).unwrap() - 1), 20261231);
        assert_eq!(yyyymmdd_from_days(days_from_yyyymmdd(20280301).unwrap() - 1), 20280229);
    }
}
