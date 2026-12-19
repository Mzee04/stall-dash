use anchor_lang::prelude::*;

/// Game errors start at 7000 so they never share a code with the session-keys
/// crate's errors (6000 to 6003), which the program can also return.
/// Append new errors at the end only: codes are part of the UI contract.
#[error_code(offset = 7000)]
pub enum StallError {
    #[msg("Only the admin can do this")]
    NotAdmin, // 7000
    #[msg("The game is paused")]
    Paused,
    #[msg("Day must be a real yyyymmdd date: today or tomorrow (UTC)")]
    BadDay,
    #[msg("This day's market has no seed yet")]
    DayNotSeeded,
    #[msg("This day already has a seed")]
    AlreadySeeded,
    #[msg("No more VRF requests allowed for this day")]
    TooManyRequests, // 7005
    #[msg("Wait 10 minutes before asking VRF again")]
    RetryTooSoon,
    #[msg("Fallback opens 2 minutes after the last VRF request")]
    FallbackTooSoon,
    #[msg("Wrong fallback source day")]
    BadFallbackSource,
    #[msg("Wrong run nonce")]
    BadNonce,
    #[msg("Run is not in a phase that allows this")]
    WrongPhase, // 7010
    #[msg("Unknown ingredient")]
    BadIngredient,
    #[msg("Max 30 units per ingredient")]
    MaxUnits,
    #[msg("Over the 100-coin budget")]
    OverBudget,
    #[msg("No units of that ingredient to return")]
    NothingToReturn,
    #[msg("The 60-second shift is over")]
    ShiftOver, // 7015
    #[msg("The shift is still running")]
    ShiftNotOver,
    #[msg("Out of that ingredient")]
    OutOfStock,
    #[msg("That ingredient is already on the plate")]
    AlreadyOnPlate,
    #[msg("The plate is empty")]
    EmptyPlate,
    #[msg("Unknown customer slot")]
    BadSlot, // 7020
    #[msg("No customer in that slot")]
    NoCustomer,
    #[msg("The plate does not match the ticket")]
    WrongPlate,
    #[msg("Move log is full (200 moves)")]
    LogFull,
    #[msg("Move out of order")]
    BadSequence,
    #[msg("Run cannot be delegated now")]
    NotDelegatable, // 7025
    #[msg("Too many runs for this player today")]
    TooManyRuns,
    #[msg("Signer is not this run's player or session key")]
    NotYourRun,
    #[msg("Replaying the move log does not give this run's result")]
    ReplayMismatch, // 7028
    #[msg("This run is already verified")]
    AlreadyVerified,
    #[msg("Unknown stall upgrade")]
    BadCosmetic, // 7030
    #[msg("You already own this upgrade")]
    AlreadyOwned,
    #[msg("Not enough Stall Shares")]
    NotEnoughShares,
    #[msg("Nickname: 1 to 16 letters, digits, space, dot, dash or underscore")]
    BadNickname,
    #[msg("Feedback: fun 1 to 5, the other answers 1 (yes) or 2 (no), after a finished shift")]
    BadFeedback,
}
