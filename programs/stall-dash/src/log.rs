//! Packed move log: 2 bytes per move, little-endian u16.
//!
//!   bits 15..13  opcode (3 bits)
//!   bits 12..10  argument (3 bits): ingredient 0-5 or slot 0-2, else 0
//!   bits  9..0   time since the previous move, in 1/10 s (capped at 1023)
//!
//! Time comes from ER slots, not from the client: the program reads the ER
//! clock's slot on each move and converts the slot gap at `ER_SLOT_MS`.

/// Moves a run can log (preallocated).
pub const MAX_MOVES: usize = 200;
pub const LOG_BYTES: usize = MAX_MOVES * 2;

/// devnet-us ER slot length, measured 17 Dec 2026 (9.9 to 10.1 ms per slot
/// over 5 samples). Used only to turn slot gaps into 1/10 s for the log; the
/// 60 s shift limit is checked with the ER clock's unix timestamp.
pub const ER_SLOT_MS: u64 = 10;
pub const MAX_DT: u16 = 1023;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Op {
    BuyUp = 0,
    BuyDown = 1,
    Add = 2,
    Serve = 3,
    Bin = 4,
    Open = 5,
    Skip = 6,
}

impl Op {
    pub fn from_u8(v: u8) -> Option<Op> {
        Some(match v {
            0 => Op::BuyUp,
            1 => Op::BuyDown,
            2 => Op::Add,
            3 => Op::Serve,
            4 => Op::Bin,
            5 => Op::Open,
            6 => Op::Skip,
            _ => return None,
        })
    }
}

pub fn pack(op: Op, arg: u8, dt_tenths: u16) -> u16 {
    ((op as u16) << 13) | (((arg & 0b111) as u16) << 10) | dt_tenths.min(MAX_DT)
}

pub fn unpack(word: u16) -> (Option<Op>, u8, u16) {
    (Op::from_u8((word >> 13) as u8), ((word >> 10) & 0b111) as u8, word & MAX_DT)
}

/// Slot gap to tenths of a second, rounded, capped at 1023 (102.3 s).
pub fn tenths_between(prev_slot: u64, slot: u64) -> u16 {
    let ms = slot.saturating_sub(prev_slot).saturating_mul(ER_SLOT_MS);
    ((ms + 50) / 100).min(MAX_DT as u64) as u16
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pack_unpack_round_trip() {
        for op in 0..7u8 {
            for arg in 0..8u8 {
                for dt in [0u16, 1, 9, 10, 512, 1022, 1023] {
                    let o = Op::from_u8(op).unwrap();
                    assert_eq!(unpack(pack(o, arg, dt)), (Some(o), arg, dt));
                }
            }
        }
        assert_eq!(unpack(pack(Op::Serve, 2, 5000)).2, 1023);
        assert_eq!(unpack(0b111 << 13).0, None);
    }

    #[test]
    fn tenths_from_slots() {
        assert_eq!(tenths_between(100, 100), 0);
        assert_eq!(tenths_between(100, 104), 0); // 40 ms
        assert_eq!(tenths_between(100, 105), 1); // 50 ms rounds up
        assert_eq!(tenths_between(100, 125), 3); // 250 ms
        assert_eq!(tenths_between(0, 1_000_000), 1023);
        assert_eq!(tenths_between(200, 100), 0);
    }
}
