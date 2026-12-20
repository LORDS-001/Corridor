//! Interfaces shared by the Corridor contracts.
#![no_std]

use soroban_sdk::{contractclient, contracttype, Address, Bytes, Env, String, Symbol, U256};

/// Oracle quorum and peg gate. Implementations fail with codes 101 and up,
/// which the router re-raises unchanged.
#[contractclient(name = "PriceGuardClient")]
pub trait PriceGuard {
    fn check_peg(env: Env, asset: Address);
    fn check_rate(env: Env, asset_in: Address, amount_in: i128, usdc_out: i128, max_dev_bps: u32);
}

/// Swaps `amount_in` of `token_in`, already transferred to the adapter, and
/// sends the `token_out` it gets to `to`. There is no minimum here on purpose:
/// callers must measure their own balance change and enforce their own.
#[contractclient(name = "DexAdapterClient")]
pub trait DexAdapter {
    fn swap_exact_in(
        env: Env,
        to: Address,
        token_in: Address,
        token_out: Address,
        amount_in: i128,
    ) -> i128;
}

/// The one function Corridor uses on Circle's CCTP V2 MessageTransmitter.
#[contractclient(name = "MessageTransmitterClient")]
pub trait MessageTransmitter {
    fn receive_message(env: Env, caller: Address, message: Bytes, attestation: Bytes) -> bool;
}

/// SEP-40 price feed, as served by Reflector.
#[contractclient(name = "Sep40Client")]
pub trait Sep40 {
    fn lastprice(env: Env, asset: Sep40Asset) -> Option<Sep40Price>;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Sep40Asset {
    Stellar(Address),
    Other(Symbol),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Sep40Price {
    pub price: i128,
    /// Unix seconds.
    pub timestamp: u64,
}

/// RedStone's multi-feed adapter.
#[contractclient(name = "RedStoneClient")]
pub trait RedStone {
    fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePrice;
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RedStonePrice {
    /// Unix milliseconds.
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}
