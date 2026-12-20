//! Price guard: decides whether a coin is safe to accept and a swap was fair.
//!
//! Every answer needs a quorum of fresh readings from different oracle
//! contracts. An oracle that fails, or has nothing to say, counts as no reading.
#![no_std]

mod quorum;

#[cfg(test)]
mod test;

use corridor_interfaces::{RedStoneClient, Sep40Asset, Sep40Client};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env, String, Symbol, Vec,
};

use quorum::{Reading, Readings, MAX_FEEDS};

const DAY_LEDGERS: u32 = 17_280;
/// Prices are handled with 8 decimals, so one dollar is 100,000,000.
const PRICE_DECIMALS: u32 = 8;
const DOLLAR: i128 = 100_000_000;
/// Accepted coins must trade within 1% of a dollar.
const PEG_BAND: i128 = DOLLAR / 100;
/// A reading further ahead of the ledger clock than this is ignored.
const MAX_CLOCK_SKEW: u64 = 60;
const BPS: i128 = 10_000;

/// Codes start at 101 so the router can pass them through unchanged.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    PegBroken = 101,
    StaleOracle = 102,
    QuorumFailed = 103,
    RateDeviation = 104,
    FeedNotConfigured = 105,
    InvalidConfig = 106,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FeedId {
    /// Reflector and other SEP-40 feeds.
    Sep40(Symbol),
    RedStone(String),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Feed {
    pub contract: Address,
    pub id: FeedId,
    /// Decimals of the price this feed reports.
    pub decimals: u32,
    pub max_age_secs: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeedConfig {
    pub feeds: Vec<Feed>,
    pub min_agree: u32,
    pub asset_decimals: u32,
}

#[contracttype]
enum DataKey {
    Admin,
    Usdc,
    Feeds(Address),
}

#[contractevent]
pub struct FeedsSet {
    #[topic]
    pub asset: Address,
    pub feeds: u32,
    pub min_agree: u32,
}

#[contract]
pub struct PriceGuardContract;

#[contractimpl]
impl PriceGuardContract {
    pub fn __constructor(env: Env, admin: Address, usdc: Address) {
        let s = env.storage().instance();
        s.set(&DataKey::Admin, &admin);
        s.set(&DataKey::Usdc, &usdc);
        s.extend_ttl(7 * DAY_LEDGERS, 30 * DAY_LEDGERS);
    }

    /// Sets which oracles price `asset` and how many must agree. Each feed must
    /// be a different contract, so one oracle can never outvote itself.
    pub fn set_feeds(env: Env, asset: Address, feeds: Vec<Feed>, min_agree: u32) {
        let s = env.storage().instance();
        s.get::<_, Address>(&DataKey::Admin).unwrap().require_auth();

        let distinct = (0..feeds.len()).all(|i| {
            let contract = feeds.get_unchecked(i).contract;
            (0..i).all(|j| feeds.get_unchecked(j).contract != contract)
        });
        if min_agree < 2
            || min_agree > feeds.len()
            || feeds.len() > MAX_FEEDS as u32
            || feeds.iter().any(|f| f.decimals > 18 || f.max_age_secs == 0)
            || !distinct
        {
            panic_with_error!(&env, Error::InvalidConfig);
        }
        let config = FeedConfig {
            asset_decimals: TokenClient::new(&env, &asset).decimals(),
            min_agree,
            feeds,
        };
        s.set(&DataKey::Feeds(asset.clone()), &config);
        FeedsSet {
            asset,
            feeds: config.feeds.len(),
            min_agree,
        }
        .publish(&env);
    }

    pub fn get_feeds(env: Env, asset: Address) -> Option<FeedConfig> {
        env.storage().instance().get(&DataKey::Feeds(asset))
    }

    /// The agreed price of `asset` in dollars, with 8 decimals.
    pub fn price(env: Env, asset: Address) -> i128 {
        agreed_price(&env, &load_feeds(&env, &asset)).0
    }

    /// Fails unless enough oracles agree that `asset` is within 1% of a dollar.
    pub fn check_peg(env: Env, asset: Address) {
        let config = load_feeds(&env, &asset);
        let (price, readings) = agreed_price(&env, &config);
        let in_band = |p: i128| (p - DOLLAR).abs() <= PEG_BAND;
        if !in_band(price) || readings.count(in_band) < config.min_agree {
            panic_with_error!(&env, Error::PegBroken);
        }
    }

    /// Fails if swapping `amount_in` of `asset_in` for `usdc_out` strayed more
    /// than `max_dev_bps` from the oracle rate, in either direction.
    pub fn check_rate(
        env: Env,
        asset_in: Address,
        amount_in: i128,
        usdc_out: i128,
        max_dev_bps: u32,
    ) {
        let usdc: Address = env.storage().instance().get(&DataKey::Usdc).unwrap();
        let (coin, dollar) = (load_feeds(&env, &asset_in), load_feeds(&env, &usdc));
        let value_in = amount_in * agreed_price(&env, &coin).0 * 10i128.pow(dollar.asset_decimals);
        let expected = value_in / (agreed_price(&env, &dollar).0 * 10i128.pow(coin.asset_decimals));
        if (usdc_out - expected).abs() * BPS > expected * max_dev_bps as i128 {
            panic_with_error!(&env, Error::RateDeviation);
        }
    }
}

fn load_feeds(env: &Env, asset: &Address) -> FeedConfig {
    env.storage()
        .instance()
        .get(&DataKey::Feeds(asset.clone()))
        .unwrap_or_else(|| panic_with_error!(env, Error::FeedNotConfigured))
}

fn agreed_price(env: &Env, config: &FeedConfig) -> (i128, Readings) {
    let mut readings = Readings::default();
    for feed in config.feeds.iter() {
        readings.push(read(env, &feed));
    }
    match readings.agree(config.min_agree) {
        Ok(price) => (price, readings),
        Err(e) => panic_with_error!(env, e),
    }
}

/// Reads one oracle. Any failure is an absent reading, never an error.
fn read(env: &Env, feed: &Feed) -> Reading {
    let Some((price, timestamp)) = fetch(env, feed) else {
        return Reading::Absent;
    };
    let now = env.ledger().timestamp();
    match to_price_decimals(price, feed.decimals) {
        _ if timestamp > now + MAX_CLOCK_SKEW => Reading::Absent,
        _ if now.saturating_sub(timestamp) > feed.max_age_secs => Reading::Stale,
        Some(p) if p > 0 => Reading::Fresh(p),
        _ => Reading::Absent,
    }
}

/// The raw price and its time in Unix seconds.
fn fetch(env: &Env, feed: &Feed) -> Option<(i128, u64)> {
    match &feed.id {
        FeedId::Sep40(symbol) => {
            let asset = Sep40Asset::Other(symbol.clone());
            match Sep40Client::new(env, &feed.contract).try_lastprice(&asset) {
                Ok(Ok(Some(p))) => Some((p.price, p.timestamp)),
                _ => None,
            }
        }
        FeedId::RedStone(id) => {
            match RedStoneClient::new(env, &feed.contract).try_read_price_data_for_feed(id) {
                Ok(Ok(p)) => {
                    let price = i128::try_from(p.price.to_u128()?).ok()?;
                    Some((price, p.package_timestamp / 1_000))
                }
                _ => None,
            }
        }
    }
}

fn to_price_decimals(price: i128, decimals: u32) -> Option<i128> {
    if decimals >= PRICE_DECIMALS {
        Some(price / 10i128.pow(decimals - PRICE_DECIMALS))
    } else {
        price.checked_mul(10i128.pow(PRICE_DECIMALS - decimals))
    }
}
