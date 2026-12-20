//! Interfaces shared by the Corridor contracts.
#![no_std]

use soroban_sdk::{contractclient, Address, Bytes, Env};

/// Oracle quorum and peg gate. Implementations fail with codes 101 and up,
/// which the router re-raises unchanged.
#[contractclient(name = "PriceGuardClient")]
pub trait PriceGuard {
    fn check_peg(env: Env, asset: Address);
    fn check_rate(env: Env, asset_in: Address, amount_in: i128, usdc_out: i128, max_dev_bps: u32);
}

/// Swaps `amount_in` of `token_in`, already transferred to the adapter, and
/// sends at least `min_out` of `token_out` to `to`. Callers must measure their
/// own balance change instead of trusting the return value.
#[contractclient(name = "DexAdapterClient")]
pub trait DexAdapter {
    fn swap_exact_in(
        env: Env,
        to: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
        min_out: i128,
    ) -> i128;
}

/// The one function Corridor uses on Circle's CCTP V2 MessageTransmitter.
#[contractclient(name = "MessageTransmitterClient")]
pub trait MessageTransmitter {
    fn receive_message(env: Env, caller: Address, message: Bytes, attestation: Bytes) -> bool;
}
