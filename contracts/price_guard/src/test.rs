extern crate std;

use std::vec::Vec as StdVec;

use corridor_test_price_feed::{TestPriceFeed, TestPriceFeedClient};
use proptest::prelude::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, EnvTestConfig, Ledger as _},
    vec, Address, Env, InvokeError, String, Symbol, Vec, U256,
};

use crate::*;

const NOW: u64 = 1_000_000;
const MAX_AGE: u64 = 600;
/// One dollar with the test feed's 14 decimals.
const USD14: i128 = 100_000_000_000_000;
const ONE: i128 = 10_000_000;

mod redstone {
    use corridor_interfaces::RedStonePrice;
    use soroban_sdk::{contract, contractimpl, Env, String, U256};

    #[contract]
    pub struct MockRedStone;

    #[contractimpl]
    impl MockRedStone {
        pub fn set(env: Env, price: U256, seconds: u64) {
            let data = RedStonePrice {
                package_timestamp: seconds * 1_000,
                price,
                write_timestamp: seconds * 1_000,
            };
            env.storage().instance().set(&0u32, &data);
        }
        /// Like the real adapter, traps when it has no data.
        pub fn read_price_data_for_feed(env: Env, _feed_id: String) -> RedStonePrice {
            env.storage().instance().get(&0u32).unwrap()
        }
    }
}

struct Setup {
    env: Env,
    guard: PriceGuardContractClient<'static>,
    coin: Address,
    usdc: Address,
    feeds: StdVec<TestPriceFeedClient<'static>>,
}

const COIN: Symbol = symbol_short!("COIN");
const USDC: Symbol = symbol_short!("USDC");

impl Setup {
    /// A guard whose coin has one feed per entry in `prices`, in thousandths of
    /// a dollar, and whose USDC is worth exactly a dollar.
    fn new(prices: &[i128], min_agree: u32) -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        env.ledger().set_timestamp(NOW);
        let admin = Address::generate(&env);
        let token = || {
            env.register_stellar_asset_contract_v2(admin.clone())
                .address()
        };
        let (coin, usdc) = (token(), token());
        let guard = env.register(PriceGuardContract, (&admin, &usdc));
        let feeds = (0..6)
            .map(|_| TestPriceFeedClient::new(&env, &env.register(TestPriceFeed, (&admin,))))
            .collect();
        let s = Setup {
            guard: PriceGuardContractClient::new(&env, &guard),
            env,
            coin,
            usdc,
            feeds,
        };
        for (i, f) in s.feeds.iter().enumerate() {
            f.set_price(&USDC, &USD14, &NOW);
            if let Some(p) = prices.get(i) {
                s.set(i, *p, NOW);
            }
        }
        s.guard
            .set_feeds(&s.coin, &s.sep40(prices.len(), COIN), &min_agree);
        s.guard.set_feeds(&s.usdc, &s.sep40(2, USDC), &2);
        s
    }
    fn set(&self, feed: usize, thousandths: i128, timestamp: u64) {
        self.feeds[feed].set_price(&COIN, &(thousandths * USD14 / 1_000), &timestamp);
    }
    fn sep40(&self, n: usize, symbol: Symbol) -> Vec<Feed> {
        let mut feeds = Vec::new(&self.env);
        for f in &self.feeds[..n] {
            feeds.push_back(Feed {
                contract: f.address.clone(),
                id: FeedId::Sep40(symbol.clone()),
                decimals: 14,
                max_age_secs: MAX_AGE,
            });
        }
        feeds
    }
    fn peg(&self) -> Option<Error> {
        err(self.guard.try_check_peg(&self.coin))
    }
    fn rate(&self, amount_in: i128, usdc_out: i128, bps: u32) -> Option<Error> {
        err(self
            .guard
            .try_check_rate(&self.coin, &amount_in, &usdc_out, &bps))
    }
}

fn err<T, C>(r: Result<Result<T, C>, Result<soroban_sdk::Error, InvokeError>>) -> Option<Error> {
    match r {
        Ok(Ok(_)) => None,
        Ok(Err(_)) => panic!("bad return value"),
        Err(Ok(e)) => Some(Error::try_from(e).expect("unknown error code")),
        Err(Err(e)) => panic!("not a contract error: {e:?}"),
    }
}

// ---------- peg gate ----------

#[test]
fn two_healthy_readings_pass() {
    let s = Setup::new(&[1_000, 999], 2);
    assert_eq!(s.peg(), None);
    assert_eq!(s.guard.price(&s.coin), 99_950_000);
}

#[test]
fn the_band_is_one_percent_inclusive() {
    for p in [990, 1_010] {
        assert_eq!(Setup::new(&[p, p], 2).peg(), None, "{p}");
    }
    for p in [989, 1_011] {
        assert_eq!(Setup::new(&[p, p], 2).peg(), Some(Error::PegBroken), "{p}");
    }
}

#[test]
fn a_depegged_coin_is_rejected() {
    assert_eq!(Setup::new(&[950, 950], 2).peg(), Some(Error::PegBroken));
}

#[test]
fn every_reading_in_the_quorum_must_be_in_band() {
    // The median is 0.9905, but only one of the two oracles is in band.
    assert_eq!(Setup::new(&[988, 993], 2).peg(), Some(Error::PegBroken));
}

#[test]
fn disagreeing_oracles_are_rejected() {
    assert_eq!(
        Setup::new(&[950, 1_000], 2).peg(),
        Some(Error::QuorumFailed)
    );
}

#[test]
fn a_third_oracle_outvotes_one_outlier() {
    for outlier in [500, 2_000] {
        let s = Setup::new(&[1_000, outlier, 999], 2);
        assert_eq!(s.peg(), None);
    }
    // but not when all three must agree
    let s = Setup::new(&[1_000, 500, 999], 3);
    assert_eq!(s.peg(), Some(Error::QuorumFailed));
}

// ---------- freshness and missing data ----------

#[test]
fn readings_expire_after_their_maximum_age() {
    let s = Setup::new(&[1_000, 1_000], 2);
    s.set(1, 1_000, NOW - MAX_AGE);
    assert_eq!(s.peg(), None);
    s.set(1, 1_000, NOW - MAX_AGE - 1);
    assert_eq!(s.peg(), Some(Error::StaleOracle));
}

#[test]
fn a_spare_fresh_oracle_covers_a_stale_one() {
    let s = Setup::new(&[1_000, 1_000, 1_000], 2);
    s.set(0, 950, 1);
    assert_eq!(s.peg(), None);
}

#[test]
fn readings_from_the_future_are_ignored() {
    let s = Setup::new(&[1_000, 1_000], 2);
    s.set(1, 1_000, NOW + 60);
    assert_eq!(s.peg(), None);
    s.set(1, 1_000, NOW + 61);
    assert_eq!(s.peg(), Some(Error::QuorumFailed));
}

#[test]
fn a_silent_oracle_is_no_reading() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let mut feeds = s.sep40(2, COIN);
    let mut silent = feeds.get(1).unwrap();
    silent.id = FeedId::Sep40(symbol_short!("NOPE"));
    feeds.set(1, silent);
    s.guard.set_feeds(&s.coin, &feeds, &2);
    assert_eq!(s.peg(), Some(Error::QuorumFailed));
}

#[test]
fn a_missing_oracle_contract_is_no_reading() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let mut feeds = s.sep40(2, COIN);
    let mut gone = feeds.get(1).unwrap();
    gone.contract = Address::generate(&s.env);
    feeds.set(1, gone);
    s.guard.set_feeds(&s.coin, &feeds, &2);
    assert_eq!(s.peg(), Some(Error::QuorumFailed));
}

#[test]
fn zero_and_negative_prices_are_ignored() {
    for p in [0, -1_000] {
        let s = Setup::new(&[1_000, p], 2);
        assert_eq!(s.peg(), Some(Error::QuorumFailed));
    }
}

#[test]
fn an_unconfigured_coin_is_rejected() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let other = Address::generate(&s.env);
    let e = Some(Error::FeedNotConfigured);
    assert_eq!(err(s.guard.try_check_peg(&other)), e);
    assert_eq!(err(s.guard.try_price(&other)), e);
    assert_eq!(err(s.guard.try_check_rate(&other, &1, &1, &50)), e);
}

// ---------- RedStone ----------

#[test]
fn redstone_is_read_in_its_own_units() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let id = s.env.register(redstone::MockRedStone, ());
    let mock = redstone::MockRedStoneClient::new(&s.env, &id);
    let mut feeds = s.sep40(1, COIN);
    feeds.push_back(Feed {
        contract: id,
        id: FeedId::RedStone(String::from_str(&s.env, "PYUSD")),
        decimals: 8,
        max_age_secs: MAX_AGE,
    });
    s.guard.set_feeds(&s.coin, &feeds, &2);

    // It traps with no data, which counts as no reading.
    assert_eq!(s.peg(), Some(Error::QuorumFailed));
    let price = |p: u128| U256::from_u128(&s.env, p);
    mock.set(&price(99_954_972), &NOW);
    assert_eq!(s.peg(), None);
    assert_eq!(s.guard.price(&s.coin), (100_000_000 + 99_954_972) / 2);
    mock.set(&price(99_954_972), &(NOW - MAX_AGE - 1));
    assert_eq!(s.peg(), Some(Error::StaleOracle));
    mock.set(&price(u128::MAX), &NOW);
    assert_eq!(s.peg(), Some(Error::QuorumFailed));
}

// ---------- rate check ----------

#[test]
fn rate_check_allows_the_limit_and_no_more() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let x = 100 * ONE;
    assert_eq!(s.rate(x, x, 0), None);
    assert_eq!(s.rate(x, x - x / 200, 50), None);
    assert_eq!(s.rate(x, x + x / 200, 50), None);
    let e = Some(Error::RateDeviation);
    assert_eq!(s.rate(x, x - x / 200 - 1, 50), e);
    assert_eq!(s.rate(x, x + x / 200 + 1, 50), e);
    assert_eq!(s.rate(x, 0, 1_000), e);
}

#[test]
fn rate_check_prices_both_sides() {
    let s = Setup::new(&[990, 990], 2);
    let x = 100 * ONE;
    assert_eq!(s.rate(x, 99 * ONE, 0), None);
    assert_eq!(s.rate(x, x, 50), Some(Error::RateDeviation));
    // With USDC itself at 0.99, the two are at par again.
    for f in &s.feeds {
        f.set_price(&USDC, &(USD14 * 99 / 100), &NOW);
    }
    assert_eq!(s.rate(x, x, 0), None);
}

#[test]
fn rate_check_needs_a_fresh_usdc_price() {
    let s = Setup::new(&[1_000, 1_000], 2);
    s.feeds[0].set_price(&USDC, &USD14, &1);
    assert_eq!(s.rate(ONE, ONE, 50), Some(Error::StaleOracle));
    assert_eq!(s.peg(), None);
}

// ---------- configuration ----------

#[test]
fn unsafe_configurations_are_rejected() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let set = |feeds: &Vec<Feed>, min: u32| err(s.guard.try_set_feeds(&s.coin, feeds, &min));
    let bad = Some(Error::InvalidConfig);
    let two = s.sep40(2, COIN);
    assert_eq!(set(&two, 0), bad);
    assert_eq!(set(&two, 1), bad); // one oracle is never enough
    assert_eq!(set(&two, 3), bad);
    assert_eq!(set(&vec![&s.env], 2), bad);
    assert_eq!(set(&s.sep40(6, COIN), 2), bad);
    let first = two.get(0).unwrap();
    assert_eq!(set(&vec![&s.env, first.clone(), first.clone()], 2), bad);
    let mut odd = first.clone();
    odd.decimals = 19;
    assert_eq!(set(&vec![&s.env, two.get(1).unwrap(), odd], 2), bad);
    let mut ageless = first;
    ageless.max_age_secs = 0;
    assert_eq!(set(&vec![&s.env, two.get(1).unwrap(), ageless], 2), bad);
    assert_eq!(set(&s.sep40(5, COIN), 5), None);
}

#[test]
fn only_the_admin_sets_feeds() {
    let s = Setup::new(&[1_000, 1_000], 2);
    let feeds = s.sep40(2, COIN);
    s.env.set_auths(&[]);
    assert!(s.guard.try_set_feeds(&s.coin, &feeds, &2).is_err());
    let config = s.guard.get_feeds(&s.coin).unwrap();
    assert_eq!((config.min_agree, config.asset_decimals), (2, 7));
    assert_eq!(config.feeds, feeds);
}

// ---------- properties ----------

proptest! {
    #![proptest_config(ProptestConfig { failure_persistence: None, ..ProptestConfig::default() })]

    /// Whatever order readings arrive in, an accepted price sits among them and
    /// enough of them really are within 1% of it.
    #[test]
    fn an_agreed_price_is_backed_by_its_readings(
        prices in proptest::collection::vec(1i128..300_000_000, 0..=MAX_FEEDS),
        min in 2u32..=5,
    ) {
        let mut r = Readings::default();
        prices.iter().for_each(|p| r.push(Reading::Fresh(*p)));
        if let Ok(median) = r.agree(min) {
            let close = prices.iter().filter(|p| (**p - median).abs() * 100 <= median).count();
            prop_assert!(close >= min as usize);
            prop_assert!(prices.iter().any(|p| *p <= median) && prices.iter().any(|p| *p >= median));
        }
    }

    /// Order never changes the outcome.
    #[test]
    fn agreement_ignores_order(
        mut prices in proptest::collection::vec(99_000_000i128..101_000_000, 2..=MAX_FEEDS),
    ) {
        let agree = |prices: &[i128]| {
            let mut r = Readings::default();
            prices.iter().for_each(|p| r.push(Reading::Fresh(*p)));
            r.agree(2)
        };
        let before = agree(&prices);
        prices.reverse();
        prop_assert_eq!(before, agree(&prices));
    }
}
